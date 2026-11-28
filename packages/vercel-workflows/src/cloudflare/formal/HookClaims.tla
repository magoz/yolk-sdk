---------------------------- MODULE HookClaims ----------------------------
(***************************************************************************)
(* The Cloudflare runtime's hook tokens: one token, two workflow runs whose *)
(* bodies (`Body`) create two hooks each on it. A hook takes the token via  *)
(* the token's hook index (`WorkflowRun.hookClaim`, `durable-object.ts`),   *)
(* which names the run that took it last and asks that run (`hookHeld`)     *)
(* whether it still holds it before giving it to another. Each action names *)
(* the function it stands for (`execution.ts` unless said otherwise).       *)
(*                                                                         *)
(* A Durable Object runs one JS turn at a time, so the synchronous code     *)
(* between two awaits is one action. An RPC to another object is a step of  *)
(* its own, and its answer another; the awaiting object takes other calls   *)
(* meanwhile (its input gate is open while it awaits).                      *)
(*                                                                         *)
(* Bounds: those bodies, one failed index call (`MaxFaults`) or one restart *)
(* of a run object (`Restarting`); the check takes seconds per config.      *)
(*                                                                         *)
(* Left out: payload values (a payload is "the first one"), other tokens    *)
(* (`claimChains` keeps tokens apart), timing (the 10 s `hookHeld` bound    *)
(* and the backoff are the `IndexFault` step), `resumeHook`'s retries       *)
(* (every `Route` is a fresh client call), and a cancel before a body's end *)
(* (a run ends only at its last instruction).                               *)
(*                                                                         *)
(* Assumptions beyond the code's guards:                                    *)
(* - `Apply` waits until every disposal of the instance is released. The    *)
(*   code has no such check: a batch applies its releases before its claims *)
(*   (`applyHookChanges`). They agree for these bodies, where every dispose *)
(*   comes before the next create, so its release is in that create's      *)
(*   batch or an earlier one; a body disposing an older hook after creating *)
(*   a newer one would need the batches modelled.                          *)
(* - `Replay` is one step: the replayed body reaches the point it had      *)
(*   reached (its hooks created and disposed again, from the journal)       *)
(*   before any other action of the run. A body whose replay stops earlier *)
(*   (an unjournaled await before a dispose) is not modelled.               *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS
  Restarting,    \* the runs whose object may restart (be evicted), once each
  MaxFaults,     \* failed index calls in a behaviour
  \* Guards: TRUE in the code. A configuration sets one FALSE to show what it carries.
  ClaimChain,    \* `hookClaim` decides one claim at a time (`this.hookClaims`)
  HeldCheck,     \* `decideHookClaim` asks the named run (`hookHeld`) before taking its token
  HeldClaiming,  \* `claimsHook` (what `hookHeld` answers) counts a claim awaiting its answer
  RowAfterGrant, \* `claimHook` writes the hook's row only once the index granted it
  JournalFirst,  \* `hook()` replays a journaled outcome instead of claiming again
  EndFrees       \* `claimsHook` answers false once the run ended (`isTerminal`)

None == "none"

\* The two runs' bodies, one instruction per step (each also stops anywhere, unfair): the returner
\* takes the token, frees it and claims it again; the arriver claims it twice without disposing,
\* so its second hook meets its own first one. Both end, which frees the token.
Body == [a |-> <<"create", "dispose", "create", "end">>, b |-> <<"create", "create", "end">>]
Runs == DOMAIN Body
G == 2
Keys == 0 .. (G - 1)
NoKey == G  \* no hook (a key past the last)
Other(r) == CHOOSE o \in Runs : o # r

\* A claim RPC is sent by one instance of a run object. An instance that restarted leaves its
\* request at the index, where it may still be decided beside the next instance's.
Slots == (Runs \X {0}) \cup (Restarting \X {1})
NoSlot == <<None, 0>>

VARIABLES
  holder,     \* the index's record (`wf_hook_run`): the run that took the token last
  lock,       \* the claim (slot) the index decides while it awaits `hookHeld`
  req,        \* per slot, its claim RPC: stage, hook, the run asked, its answer
  ended,      \* the run ended (completed, failed or cancelled)
  row,        \* the run's `wf_hook` row for the token: the hook holding it, or None
  claiming,   \* `LiveRun.claiming`: the hook whose claim awaits the index (in memory)
  busy,       \* the hook whose `claimHook` runs (`claimChains`, in memory)
  pc,         \* the body's next instruction (a replay runs to the same point again)
  made,       \* hooks the body created (a replay creates them again)
  disposed,   \* hooks the body disposed (a replay disposes them again)
  applied,    \* hooks whose claim this instance applied (in memory)
  released,   \* disposed hooks whose release this instance applied (in memory)
  gen,        \* the run object's instance (a restart starts the next)
  down,       \* the run object restarted and waits for its alarm to replay it
  journal,    \* per run and hook, its journal entry: None, "payload" or the refusing run
  route,      \* a `resumeHook` call: None, or the run the index named
  faults,
  \* Ghosts the promises read.
  grants,     \* hooks the index granted the token
  ungranted,  \* a payload was journaled for a hook the index never granted
  mismatch    \* a hook's waiter saw another outcome than its journal entry

vars == <<holder, lock, req, ended, row, claiming, busy, pc, made, disposed, applied, released,
          gen, down, journal, route, faults, grants, ungranted, mismatch>>

NoReq == [stage |-> "none", key |-> 0, asked |-> None, answer |-> FALSE]

Init ==
  /\ holder = None /\ lock = NoSlot
  /\ req = [s \in Slots |-> NoReq]
  /\ ended = [r \in Runs |-> FALSE]
  /\ row = [r \in Runs |-> NoKey] /\ claiming = [r \in Runs |-> NoKey]
  /\ busy = [r \in Runs |-> NoKey] /\ made = [r \in Runs |-> 0] /\ pc = [r \in Runs |-> 1]
  /\ disposed = [r \in Runs |-> {}] /\ applied = [r \in Runs |-> {}]
  /\ released = [r \in Runs |-> {}] /\ gen = [r \in Runs |-> 0]
  /\ down = [r \in Runs |-> FALSE]
  /\ journal = [r \in Runs |-> [k \in Keys |-> None]]
  /\ route = None /\ faults = 0
  /\ grants = {} /\ ungranted = FALSE /\ mismatch = FALSE

\* `LiveRun.isLive`: the run has not ended and this instance still runs.
Live(r) == ~ended[r] /\ ~down[r]

\* `WorkflowExecution.holdsHook`: a run that has not ended and has a row takes payloads.
Holds(r) == ~ended[r] /\ row[r] # NoKey

\* `WorkflowExecution.claimsHook`, what `hookHeld` answers.
ClaimsHook(r) ==
  (~ended[r] \/ ~EndFrees) /\ (row[r] # NoKey \/ (HeldClaiming /\ claiming[r] # NoKey))

\* `refuseHook`: journals the refusal when the hook has no entry yet, and rejects its waiter (gone
\* once a payload answered it). A waiter rejected by another run than the journaled one sees what no
\* other execution saw.
Refuse(r, k, by) ==
  /\ journal' = [journal EXCEPT ![r][k] = IF @ = None THEN by ELSE @]
  /\ mismatch' = (mismatch \/ journal[r][k] \notin {None, "payload", by})

\* The `finally` of `claimHook`: the hook no longer claims.
Settle(r, k) ==
  /\ busy' = [busy EXCEPT ![r] = NoKey]
  /\ claiming' = [claiming EXCEPT ![r] = IF @ = k THEN NoKey ELSE @]

-----------------------------------------------------------------------------
\* The body runs its next instruction while its instance is live.
\* - "create": `createHook` (`LiveRun.hook`), a new hook on the token.
\* - "dispose": `hook.dispose()` (`LiveRun.disposeHook`) of its oldest live hook. A claim of the hook
\*   stops counting at once; its release waits for the next macrotask (`Release`).
\* - "end": the run returns (`finishRun`); its rows stay, and no longer count.
Step(r) ==
  /\ Live(r) /\ pc[r] <= Len(Body[r])
  /\ pc' = [pc EXCEPT ![r] = @ + 1]
  /\ CASE Body[r][pc[r]] = "create" ->
          /\ made' = [made EXCEPT ![r] = @ + 1]
          /\ UNCHANGED <<ended, claiming, disposed>>
       [] Body[r][pc[r]] = "dispose" ->
          LET live == {k \in Keys : k < made[r] /\ k \notin disposed[r]}
              k == CHOOSE x \in live : \A y \in live : x <= y
          IN /\ live # {}
             /\ disposed' = [disposed EXCEPT ![r] = @ \cup {k}]
             /\ claiming' = [claiming EXCEPT ![r] = IF @ = k THEN NoKey ELSE @]
             /\ UNCHANGED <<ended, made>>
       [] OTHER ->
          /\ ended' = [ended EXCEPT ![r] = TRUE]
          /\ UNCHANGED <<claiming, made, disposed>>
  /\ UNCHANGED <<holder, lock, req, row, busy, applied, released, gen, down, journal, route,
                 faults, grants, ungranted, mismatch>>

-----------------------------------------------------------------------------
\* `applyHookChanges`, its releases: a disposed hook frees only its own row.
Release(r, k) ==
  /\ ~down[r] /\ k \in disposed[r] /\ k \notin released[r]
  /\ released' = [released EXCEPT ![r] = @ \cup {k}]
  /\ row' = [row EXCEPT ![r] = IF @ = k THEN NoKey ELSE @]
  /\ UNCHANGED <<holder, lock, req, ended, claiming, busy, pc, made, disposed, applied, gen, down,
                 journal, route, faults, grants, ungranted, mismatch>>

\* The hooks the run may claim: created, neither disposed nor applied. A hook with a journal entry
\* returns it instead of claiming (`hook()`, `JournalFirst`).
ToClaim(r) ==
  {k \in Keys : /\ k < made[r] /\ k \notin disposed[r] /\ k \notin applied[r]
                /\ (journal[r][k] = None \/ ~JournalFirst)}

\* `applyHookChanges`, then `claimHook` up to its `requestClaim`: one turn. The batch applies its
\* releases first, and a claim on the token waits for the run's claim before it (`claimChains`),
\* in creation order.
Apply(r) ==
  /\ Live(r) /\ busy[r] = NoKey /\ ToClaim(r) # {} /\ req[<<r, gen[r]>>].stage = "none"
  /\ disposed[r] \subseteq released[r]
  /\ LET k == CHOOSE x \in ToClaim(r) : \A y \in ToClaim(r) : x <= y IN
     /\ applied' = [applied EXCEPT ![r] = @ \cup {k}]
     /\ IF row[r] # NoKey /\ row[r] # k
        \* Another hook of the run holds the token: refused, the index never asked.
        THEN /\ Refuse(r, k, r)
             /\ UNCHANGED <<req, row, claiming, busy>>
        ELSE /\ claiming' = [claiming EXCEPT ![r] = k]
             /\ busy' = [busy EXCEPT ![r] = k]
             /\ req' = [req EXCEPT ![<<r, gen[r]>>] = [NoReq EXCEPT !.stage = "sent", !.key = k]]
             /\ row' = IF RowAfterGrant THEN row ELSE [row EXCEPT ![r] = k]
             /\ UNCHANGED <<journal, mismatch>>
  /\ UNCHANGED <<holder, lock, ended, pc, made, disposed, released, gen, down, route,
                 faults, grants, ungranted>>

-----------------------------------------------------------------------------
\* The index (`hookClaim` -> `decideHookClaim`). Reading its record and granting, with no await
\* between them, is one turn; asking the holder awaits `hookHeld`.
IndexRead(s) ==
  /\ req[s].stage = "sent"
  /\ ClaimChain => lock = NoSlot
  /\ IF holder \in {None, s[1]} \/ ~HeldCheck
     THEN /\ holder' = s[1]
          /\ grants' = grants \cup {<<s[1], req[s].key>>}
          /\ req' = [req EXCEPT ![s].stage = "claimed"]
          /\ UNCHANGED lock
     ELSE /\ req' = [req EXCEPT ![s].stage = "asking", ![s].asked = holder]
          /\ lock' = IF ClaimChain THEN s ELSE lock
          /\ UNCHANGED <<holder, grants>>
  /\ UNCHANGED <<ended, row, claiming, busy, pc, made, disposed, applied, released, gen, down,
                 journal, route, faults, ungranted, mismatch>>

\* `WorkflowRun.hookHeld` on the named run: one turn there. A restarted object answers from its
\* row alone (its claims went with the old instance).
HeldAnswer(s) ==
  /\ req[s].stage = "asking"
  /\ req' = [req EXCEPT ![s].stage = "answered", ![s].answer = ClaimsHook(req[s].asked)]
  /\ UNCHANGED <<holder, lock, ended, row, claiming, busy, pc, made, disposed, applied, released,
                 gen, down, journal, route, faults, grants, ungranted, mismatch>>

\* `decideHookClaim` after the answer: refused while the holder holds or claims, else granted.
IndexDecide(s) ==
  /\ req[s].stage = "answered"
  /\ lock' = IF lock = s THEN NoSlot ELSE lock
  /\ IF req[s].answer
     THEN /\ req' = [req EXCEPT ![s].stage = "refused"]
          /\ UNCHANGED <<holder, grants>>
     ELSE /\ holder' = s[1]
          /\ grants' = grants \cup {<<s[1], req[s].key>>}
          /\ req' = [req EXCEPT ![s].stage = "claimed"]
  /\ UNCHANGED <<ended, row, claiming, busy, pc, made, disposed, applied, released, gen, down,
                 journal, route, faults, ungranted, mismatch>>

\* The call fails without a decision: the index object reset, or `hookHeld` failed or outlasted
\* `hookHeldTimeoutMs`. The claiming run sees an error.
IndexFault(s) ==
  /\ faults < MaxFaults /\ req[s].stage \in {"sent", "asking", "answered"}
  /\ faults' = faults + 1
  /\ lock' = IF lock = s THEN NoSlot ELSE lock
  /\ req' = [req EXCEPT ![s].stage = "failed"]
  /\ UNCHANGED <<holder, ended, row, claiming, busy, pc, made, disposed, applied, released, gen, down,
                 journal, route, grants, ungranted, mismatch>>

-----------------------------------------------------------------------------
\* `claimHook` gets the answer (`requestClaim` an error). An answer to an earlier instance of the
\* run object is lost with that instance.
Reply(s) ==
  /\ req[s].stage \in {"claimed", "refused", "failed"}
  /\ LET r == s[1]
         k == req[s].key
     IN
     IF s[2] # gen[r]
     THEN /\ req' = [req EXCEPT ![s] = NoReq]
          /\ UNCHANGED <<row, claiming, busy, journal, mismatch>>
     ELSE IF req[s].stage = "failed"
     \* `requestClaim` waits to retry (its backoff); the claim still counts meanwhile.
     THEN /\ req' = [req EXCEPT ![s].stage = "backoff"]
          /\ UNCHANGED <<row, claiming, busy, journal, mismatch>>
     ELSE IF ~Live(r)
     THEN /\ req' = [req EXCEPT ![s] = NoReq]
          /\ Settle(r, k)
          /\ UNCHANGED <<row, journal, mismatch>>
     ELSE IF req[s].stage = "claimed"
     \* Disposed meanwhile: it never takes the row.
     THEN /\ row' = [row EXCEPT ![r] = IF k \in disposed[r] THEN @ ELSE k]
          /\ req' = [req EXCEPT ![s] = NoReq]
          /\ Settle(r, k)
          /\ UNCHANGED <<journal, mismatch>>
     ELSE /\ row' = [row EXCEPT ![r] = IF @ = k THEN NoKey ELSE @]
          /\ Refuse(r, k, req[s].asked)
          /\ req' = [req EXCEPT ![s] = NoReq]
          /\ Settle(r, k)
  /\ UNCHANGED <<holder, lock, ended, pc, made, disposed, applied, released, gen, down, route,
                 faults, grants, ungranted>>

\* `requestClaim` after its backoff (a disposal or a halt ends the wait at once): calls the index
\* again, or gives up once the run ended or the hook was disposed. An earlier instance's backoff
\* never ends: its timer went with it.
Retry(s) ==
  /\ req[s].stage = "backoff"
  /\ IF s[2] # gen[s[1]]
     THEN /\ req' = [req EXCEPT ![s] = NoReq]
          /\ UNCHANGED <<claiming, busy>>
     ELSE IF ~Live(s[1]) \/ req[s].key \in disposed[s[1]]
     THEN /\ req' = [req EXCEPT ![s] = NoReq]
          /\ Settle(s[1], req[s].key)
     ELSE /\ req' = [req EXCEPT ![s].stage = "sent"]
          /\ UNCHANGED <<claiming, busy>>
  /\ UNCHANGED <<holder, lock, ended, row, pc, made, disposed, applied, released, gen, down, journal,
                 route, faults, grants, ungranted, mismatch>>

-----------------------------------------------------------------------------
\* The run object is evicted: its in-memory claims, chains and applied changes are lost; its
\* storage (row, journal) stays. Its claim RPC may still be decided at the index.
Restart(r) ==
  /\ r \in Restarting /\ gen[r] = 0 /\ ~ended[r]
  /\ gen' = [gen EXCEPT ![r] = @ + 1]
  /\ down' = [down EXCEPT ![r] = TRUE]
  /\ claiming' = [claiming EXCEPT ![r] = NoKey]
  /\ busy' = [busy EXCEPT ![r] = NoKey]
  /\ applied' = [applied EXCEPT ![r] = {}]
  /\ released' = [released EXCEPT ![r] = {}]
  /\ UNCHANGED <<holder, lock, req, ended, row, pc, made, disposed, journal, route, faults, grants,
                 ungranted, mismatch>>

\* The guard alarm (armed by `requestClaim`) fires: `alarm` -> `wake` -> `kick` replays the body,
\* which creates and disposes its hooks again, each reading its journal entry first.
Replay(r) ==
  /\ down[r]
  /\ down' = [down EXCEPT ![r] = FALSE]
  /\ UNCHANGED <<holder, lock, req, ended, row, claiming, busy, pc, made, disposed, applied, released,
                 gen, journal, route, faults, grants, ungranted, mismatch>>

-----------------------------------------------------------------------------
\* `resumeHook` (`api.ts`): reads the run the index names, then calls that run.
Route ==
  /\ route = None /\ holder # None
  /\ route' = holder
  /\ UNCHANGED <<holder, lock, req, ended, row, claiming, busy, pc, made, disposed, applied, released,
                 gen, down, journal, faults, grants, ungranted, mismatch>>

\* `WorkflowRun.resumeHook` -> `deliverHook`: a run that holds the token journals the first payload
\* of its hook; a disposed or answered hook drops it. A restarted object knows no disposal until it
\* replays (`live` is undefined): it takes the payload and replays the run (`kick`).
Deliver ==
  /\ route # None
  /\ route' = None
  /\ LET r == route
         k == row[r]
     IN
     IF Holds(r) /\ (down[r] \/ k \notin disposed[r]) /\ journal[r][k] = None
     THEN /\ journal' = [journal EXCEPT ![r][k] = "payload"]
          /\ ungranted' = (ungranted \/ <<r, k>> \notin grants)
          /\ down' = [down EXCEPT ![r] = FALSE]
     ELSE UNCHANGED <<journal, ungranted, down>>
  /\ UNCHANGED <<holder, lock, req, ended, row, claiming, busy, pc, made, disposed, applied, released,
                 gen, faults, grants, mismatch>>

-----------------------------------------------------------------------------
Next ==
  \/ Route \/ Deliver
  \/ \E s \in Slots :
       IndexRead(s) \/ HeldAnswer(s) \/ IndexDecide(s) \/ IndexFault(s) \/ Reply(s) \/ Retry(s)
  \/ \E r \in Runs :
       \/ Step(r) \/ Apply(r) \/ Restart(r) \/ Replay(r)
       \/ \E k \in Keys : Release(r, k)

\* The protocol's own steps keep running (weak fairness); the body, faults and clients may stop.
Fairness ==
  /\ \A s \in Slots :
       /\ WF_vars(IndexRead(s)) /\ WF_vars(HeldAnswer(s)) /\ WF_vars(IndexDecide(s))
       /\ WF_vars(Reply(s)) /\ WF_vars(Retry(s))
  /\ \A r \in Runs :
       WF_vars(Apply(r)) /\ WF_vars(Replay(r)) /\ \A k \in Keys : WF_vars(Release(r, k))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
TypeOK ==
  /\ holder \in Runs \cup {None} /\ lock \in Slots \cup {NoSlot}
  /\ \A s \in Slots :
       req[s].stage \in {"none", "sent", "asking", "answered", "claimed", "refused", "failed",
                         "backoff"}
  /\ \A r \in Runs :
       /\ row[r] \in Keys \cup {NoKey} /\ claiming[r] \in Keys \cup {NoKey}
       /\ busy[r] \in Keys \cup {NoKey} /\ made[r] \in 0 .. G
       /\ \A k \in Keys : journal[r][k] \in Runs \cup {None, "payload"}

\* At most one live holder per token.
OneLiveHolder == \A r \in Runs : ~(Holds(r) /\ Holds(Other(r)))

\* No payload to an unclaimed hook: a payload is journaled only for a hook the index granted.
NoPayloadToUnclaimed == ~ungranted

\* A journaled refusal replays the same: no execution of a hook sees another refusal than the one
\* journaled, nor a payload after it (`Deliver` takes none once a hook has an entry).
RefusalReplays == ~mismatch

\* A freed token can be claimed again: a claim the run sends once the other run ended makes it the
\* holder, unless the run ends or disposes the hook first. (A leads-to for every run and hook,
\* written under one `[]`: everystate names a quantified `~>` in no result.)
FreedTokenClaimable ==
  [](\A r \in Runs : \A k \in Keys :
       (ended[Other(r)] /\ req[<<r, gen[r]>>].stage = "sent" /\ req[<<r, gen[r]>>].key = k)
         => <>(Holds(r) \/ ended[r] \/ k \in disposed[r]))
=============================================================================
