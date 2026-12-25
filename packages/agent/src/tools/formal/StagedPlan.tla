---------------------------- MODULE StagedPlan ----------------------------
(****************************************************************************)
(* Staged tool plans (ADR 0005): a script staged a plan of two calls, a     *)
(* person approved it in one or two reviews, and each approved review is    *)
(* delivered once or twice (a queue redelivers a step, also while the first *)
(* delivery still runs). The promise is the ADR's: the plan is applied at   *)
(* most once, only as approved, and no answer denies what ran.              *)
(*                                                                          *)
(* Each action names the function it stands for (`plan-runtime.ts` unless   *)
(* said otherwise). One store operation or one external call is one step:   *)
(* deliveries are separate processes and interleave between any two. A      *)
(* store operation can fail before its effect or after it, and so can an    *)
(* external call (its effect lands, its answer is lost).                    *)
(*                                                                          *)
(* Each configuration removes guards (`Removed`) and says what breaks, or   *)
(* which other guard still carries the promise. Bounds: two reviews, the    *)
(* first delivered twice, one fault and one crash or interruption.          *)
(*                                                                          *)
(* No liveness: the ADR promises none. A crashed apply is never resumed;    *)
(* `unknown` is its truthful end.                                           *)
(*                                                                          *)
(* Assumed of the host, as its contracts document:                          *)
(* - `ToolPlanStore`: `put` inserts or compares, `claim` is one conditional *)
(*   update, never released; claimed plans are kept (retention).            *)
(* - `ToolLedgerStore`: `claim` inserts when absent and never hands an      *)
(*   entry over, `complete` records once. Every delivery of a review uses   *)
(*   one ledger scope, and entries live as long as the receipt.             *)
(* - `InteractionHost`: `claim` starts an accepted receipt once; a          *)
(*   submission id belongs to one review. Both receipts start accepted: the *)
(*   person approved both before either was applied.                        *)
(*                                                                          *)
(* Left out: `staging.precheck` and `beforeCall` (they only refuse calls),  *)
(* calls that pause for input (they count as applied here), files, result   *)
(* bounding, retention, and a wait's length (a wait or a lease may end at   *)
(* any moment, whatever the clocks).                                        *)
(****************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Reviews,      \* the approved reviews of the plan: "first", "second"
  Redelivered,  \* the reviews delivered twice
  HasLedger,    \* the host resolves with a tool ledger (`resolveTools(..., { ledger })`)
  MaxFaults,    \* store operations and external calls that fail
  MaxCrashes,   \* deliveries that die or are interrupted
  Removed       \* the guards taken away; {} is the code

Guards == {
  "planClaim",    \* `ToolPlanStore.claim` claims only an unclaimed plan
  "sameRefused",  \* a plan this submission claimed before is not run again (`same`)
  "receiptClaim", \* `InteractionHost.claim` gives a receipt to one delivery
  "fence",        \* apply and a redelivery's proof run behind one ledger entry
  "noTakeover",   \* a ledger entry whose lease ended is never handed over
  "oneScope",     \* every delivery of a review uses the same ledger scope (the host's part)
  "proofReads",   \* the proof also reads the plan's claim and the ledger's calls
  "fenceFirst",   \* the fence is claimed before the plan
  "callLedger",   \* an applied call runs behind its own ledger entry (the policy may leave it out)
  "ledgeredOnly", \* only a ledgered tool's missing entry proves its call never started
  "digest",       \* apply refuses a plan with another digest than the reviewed one
  "putCompares"   \* `ToolPlanStore.put` never overwrites a stored plan
}

ASSUME Removed \subseteq Guards /\ Redelivered \subseteq Reviews

Has(guard) == guard \notin Removed

Calls == {1, 2}
Selected == [first |-> {1, 2}, second |-> {2}]
Deliveries == (Reviews \X {1}) \cup (Redelivered \X {2})
Scopes == IF Has("oneScope") THEN {1} ELSE {1, 2}

\* `<<review, scope>>`: the ledger entries (the fence and the calls) a delivery reaches.
KeyOf(w) == <<w[1], IF Has("oneScope") THEN 1 ELSE w[2]>>
Keys == Reviews \X Scopes

Fenced == HasLedger /\ Has("fence")
CallsLedgered == HasLedger /\ Has("callLedger")

\* A result: each call's status, and whether the plan can still be reviewed (`reviewAgain`, and the
\* fenced listing: "the plan stays unclaimed and reviewable"). `Silent` says nothing about the
\* calls: a `ToolError`, the generic notice, or no answer.
Silent == [calls |-> [c \in Calls |-> "none"], again |-> FALSE]

\* `refusedResult`: "Nothing was applied."
Refused(r, again) ==
  [calls |-> [c \in Calls |-> IF c \in Selected[r] THEN "not_run" ELSE "skipped"], again |-> again]

VARIABLES
  delivery,   \* per delivery: `pc`, the call it is `at`, its result so far, the claim it `saw`
              \* and the plan it read (`copy`)
  answer,     \* per delivery, the result it returned to the model
  receipt,    \* per review, its receipt: accepted, started or settled, and the settled result
  stored,     \* the plan under the plan's id: "reviewed", or "other" once overwritten
  owner,      \* the plan's `claimedBy`: a review (its one submission), or "nobody"
  fence,      \* per key, the review call's ledger entry: none, live, lapsed or done, and its result
  entry,      \* per key and call, the applied call's ledger entry
  faults, crashes,
  \* Ghosts the promises read.
  effects,    \* per review and call, how often the external effect landed
  unapproved  \* an effect landed that the review's person had not approved

vars == <<delivery, answer, receipt, stored, owner, fence, entry, faults, crashes, effects,
          unapproved>>

Idle == [pc |-> "new", at |-> 0, res |-> Silent, saw |-> "nobody", copy |-> "reviewed"]
At(pc) == [Idle EXCEPT !.pc = pc]

Init ==
  /\ delivery = [w \in Deliveries |-> Idle]
  /\ answer = [w \in Deliveries |-> Silent]
  /\ receipt = [r \in Reviews |-> [status |-> "accepted", res |-> Silent]]
  /\ stored = "reviewed" /\ owner = "nobody"
  /\ fence = [k \in Keys |-> [state |-> "none", res |-> Silent]]
  /\ entry = [k \in Keys |-> [c \in Calls |-> "none"]]
  /\ faults = 0 /\ crashes = 0
  /\ effects = [r \in Reviews |-> [c \in Calls |-> 0]]
  /\ unapproved = FALSE

Go(w, next) == delivery' = [delivery EXCEPT ![w] = next]
Goto(w, pc) == Go(w, [delivery[w] EXCEPT !.pc = pc])

\* A step carrying the result `res` on to `pc`.
Carry(w, pc, res) == Go(w, [At(pc) EXCEPT !.res = res])

\* The delivery ends with `res` as its answer.
Finish(w, res) ==
  /\ Go(w, At("done"))
  /\ answer' = [answer EXCEPT ![w] = res]

Fault == faults < MaxFaults /\ faults' = faults + 1
NoFault == UNCHANGED faults

\* The ledger's `list` of the review's calls: each entry's status, "none" without an entry.
\* `readable`: the ledger answered.
Rows(w, readable) ==
  [c \in Calls |-> IF ~readable THEN "none"
                   ELSE IF entry[KeyOf(w)][c] = "claimed" THEN "unknown" ELSE entry[KeyOf(w)][c]]

\* `listing`: an entry gives its call's status; a call without one is `not_run` only when that is
\* proven (`neverRuns`), else `unknown`.
Listing(r, rows, basis, claimedBy, readable) ==
  LET neverRuns ==
        \/ claimedBy \notin {"nobody", r}
        \/ basis = "fenced"
        \/ basis = "ended" /\ readable /\ (CallsLedgered \/ ~Has("ledgeredOnly"))
  IN [calls |-> [c \in Calls |->
        IF c \notin Selected[r] THEN "skipped"
        ELSE IF rows[c] # "none" THEN rows[c]
        ELSE IF neverRuns THEN "not_run" ELSE "unknown"],
      again |-> basis = "fenced"]

\* The listing of an apply that may still run.
Uncertain(w, claimedBy, readable) ==
  Listing(w[1], Rows(w, readable), "uncertain", claimedBy, readable)

-----------------------------------------------------------------------------
\* `executeInteractionTool` (`registry.ts`): the receipt is read first.
Start(w) ==
  /\ delivery[w].pc = "new"
  /\ CASE receipt[w[1]].status = "accepted" -> Goto(w, "validate") /\ UNCHANGED answer
       [] receipt[w[1]].status = "started" -> Goto(w, "look") /\ UNCHANGED answer
       [] OTHER -> Finish(w, receipt[w[1]].res)
  /\ UNCHANGED <<receipt, stored, owner, fence, entry, faults, crashes, effects, unapproved>>

\* `validateCall` and `validateSelection` load the plan (`load`): the reviewed digest, unclaimed.
Validate(w) ==
  /\ delivery[w].pc = "validate"
  /\ Goto(w, IF owner = "nobody" /\ (stored = "reviewed" \/ ~Has("digest"))
             THEN "take" ELSE "invalid")
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, faults, crashes, effects,
                 unapproved>>

\* A failed validation reads the receipt again: another delivery may have started or settled it.
Invalid(w) ==
  /\ delivery[w].pc = "invalid"
  /\ CASE receipt[w[1]].status = "accepted" -> Finish(w, Silent)
       [] receipt[w[1]].status = "started" -> Goto(w, "look") /\ UNCHANGED answer
       [] OTHER -> Finish(w, receipt[w[1]].res)
  /\ UNCHANGED <<receipt, stored, owner, fence, entry, faults, crashes, effects, unapproved>>

\* `host.claim`: the one delivery that starts the receipt applies the plan.
Take(w) ==
  /\ delivery[w].pc = "take"
  /\ LET r == w[1]
         start == receipt' = [receipt EXCEPT ![r].status = "started"]
     IN
     \/ /\ NoFault
        /\ CASE receipt[r].status = "accepted"
                \/ (receipt[r].status = "started" /\ ~Has("receiptClaim")) ->
                /\ start /\ Goto(w, "read") /\ UNCHANGED answer
             [] receipt[r].status = "settled" -> Finish(w, receipt[r].res) /\ UNCHANGED receipt
             [] OTHER -> Goto(w, "look") /\ UNCHANGED <<answer, receipt>>
     \/ /\ Fault /\ Finish(w, Silent)
        /\ (UNCHANGED receipt \/ (receipt[r].status = "accepted" /\ start))
  /\ UNCHANGED <<stored, owner, fence, entry, crashes, effects, unapproved>>

-----------------------------------------------------------------------------
\* `apply`, before the fence: reads the started receipt and the plan, and checks the plan's digest.
AfterRead == IF Fenced /\ Has("fenceFirst") THEN "fence" ELSE "own"

Read(w) ==
  /\ delivery[w].pc = "read"
  /\ \/ /\ NoFault
        /\ IF stored = "reviewed" \/ ~Has("digest")
           THEN Go(w, [At(AfterRead) EXCEPT !.copy = stored])
           ELSE Carry(w, "settle", Refused(w[1], FALSE))
     \/ Fault /\ Carry(w, "settle", Refused(w[1], TRUE))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, effects, unapproved>>

\* The fence (`resolution.fence`, `executeLedgered` in `ledger.ts`): one ledger entry per review
\* call. An apply (`fence`) and a redelivery (`rfence`) claim the same one.
ClaimFence(k) == fence' = [fence EXCEPT ![k].state = "live"]
Held(k) == fence[k].state \in {"live", "lapsed"}

ApplyFence(w) ==
  /\ delivery[w].pc = "fence"
  /\ LET k == KeyOf(w)
         inside == IF Has("fenceFirst") THEN "own" ELSE "call"
         enter == Go(w, [delivery[w] EXCEPT !.pc = inside])
     IN
     \/ /\ NoFault
        /\ \/ fence[k].state = "none" /\ ClaimFence(k) /\ enter
           \* Recorded: its result is replayed.
           \/ /\ fence[k].state = "done"
              /\ Carry(w, "settle", fence[k].res) /\ UNCHANGED fence
           \* In flight until the wait ends, or its lease ended: listed, never run.
           \/ Held(k) /\ Goto(w, "list") /\ UNCHANGED fence
           \/ /\ fence[k].state = "lapsed" /\ ~Has("noTakeover")
              /\ ClaimFence(k) /\ enter
     \* `unavailable`: refused, saying the plan can be reviewed again.
     \/ /\ Fault /\ Carry(w, "settle", Refused(w[1], TRUE))
        /\ (UNCHANGED fence \/ (fence[k].state = "none" /\ ClaimFence(k)))
  /\ UNCHANGED <<answer, receipt, stored, owner, entry, crashes, effects, unapproved>>

\* The lease of an entry without an outcome ends: its holder died, stalled or missed heartbeats. A
\* later heartbeat only makes a waiter's listing come at the end of its wait instead.
Lapse(k) ==
  /\ fence[k].state = "live"
  /\ fence' = [fence EXCEPT ![k].state = "lapsed"]
  /\ UNCHANGED <<delivery, answer, receipt, stored, owner, entry, faults, crashes, effects,
                 unapproved>>

\* `uncertain` in `apply`: the listing behind a fence this apply did not get.
List(w) ==
  /\ delivery[w].pc = "list"
  /\ \/ NoFault /\ Carry(w, "settle", Uncertain(w, "nobody", HasLedger))
     \/ Fault /\ Carry(w, "settle", Uncertain(w, "nobody", FALSE))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, effects, unapproved>>

FirstCall(r) == CHOOSE c \in Selected[r] : \A o \in Selected[r] : c <= o

\* `store.claim`: the plan's single-use claim, before any call.
Own(w) ==
  /\ delivery[w].pc = "own"
  /\ LET r == w[1]
         out == IF Fenced /\ Has("fenceFirst") THEN "record" ELSE "settle"
         begin == Go(w, [delivery[w] EXCEPT
                           !.pc = IF Fenced /\ ~Has("fenceFirst") THEN "fence" ELSE "call",
                           !.at = FirstCall(r), !.res = Refused(r, FALSE)])
     IN
     \/ /\ NoFault
        /\ CASE owner = "nobody" \/ (owner # r /\ ~Has("planClaim")) -> owner' = r /\ begin
             [] owner = r ->
                /\ UNCHANGED owner
                /\ IF Has("sameRefused")
                   THEN Carry(w, out, Uncertain(w, "nobody", HasLedger))
                   ELSE begin
             [] OTHER -> Carry(w, out, Refused(r, FALSE)) /\ UNCHANGED owner
     \* "It may now be locked against other reviews."
     \/ /\ Fault /\ Carry(w, out, Refused(r, FALSE))
        /\ (UNCHANGED owner \/ (owner = "nobody" /\ owner' = r))
  /\ UNCHANGED <<answer, receipt, stored, fence, entry, crashes, effects, unapproved>>

-----------------------------------------------------------------------------
\* The selected calls run one at a time, in staged order. A call that fails stops the apply or not
\* (`onFailure`, either one here); the calls it does not reach stay `not_run`.
AfterCalls == IF Fenced THEN "record" ELSE "settle"

NextCall(w, status) ==
  LET c == delivery[w].at
      later == {o \in Selected[w[1]] : o > c}
      with == [delivery[w] EXCEPT !.res.calls[c] = status]
      end == [with EXCEPT !.pc = AfterCalls, !.at = 0]
  IN \/ (later = {} \/ status = "failed") /\ Go(w, end)
     \/ later # {} /\ Go(w, [with EXCEPT !.pc = "call",
                                         !.at = CHOOSE o \in later : \A x \in later : o <= x])

\* `executeRegistration`: the applied call's own ledger entry (`<reviewCallId>/<n>`). An entry that
\* is already there is replayed; without an outcome it answers an error. Neither runs the call.
Call(w) ==
  /\ delivery[w].pc = "call"
  /\ LET k == KeyOf(w)
         c == delivery[w].at
         claim == entry' = [entry EXCEPT ![k][c] = "claimed"]
     IN
     IF ~CallsLedgered THEN NoFault /\ Goto(w, "run") /\ UNCHANGED entry
     ELSE
       \/ /\ NoFault
          /\ IF entry[k][c] = "none" THEN claim /\ Goto(w, "run")
             ELSE /\ NextCall(w, IF entry[k][c] = "applied" THEN "applied" ELSE "failed")
                  /\ UNCHANGED entry
       \* The ledger is unavailable: the call is not run.
       \/ /\ Fault /\ NextCall(w, "failed")
          /\ (UNCHANGED entry \/ (entry[k][c] = "none" /\ claim))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, crashes, effects, unapproved>>

\* The tool's `execute`, an external call: its effect lands, or it fails without one.
Run(w) ==
  /\ delivery[w].pc = "run"
  /\ LET r == w[1]
         c == delivery[w].at
     IN
     \/ /\ NoFault /\ Goto(w, "landed")
        /\ effects' = [effects EXCEPT ![r][c] = IF @ = 2 THEN 2 ELSE @ + 1]
        /\ unapproved' = (unapproved \/ c \notin Selected[r] \/ delivery[w].copy # "reviewed")
     \/ /\ Fault /\ Go(w, [delivery[w] EXCEPT !.pc = "failed"])
        /\ UNCHANGED <<effects, unapproved>>
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes>>

\* The external call's answer comes back, or is lost after the effect: a `ToolError`, listed
\* `failed` (ADR 0005, "Known limitations"). The ledger records it (`complete`), or fails to.
Return(w) ==
  /\ delivery[w].pc \in {"landed", "failed"}
  /\ LET k == KeyOf(w)
         c == delivery[w].at
         record(status) == entry' = [entry EXCEPT ![k][c] = IF @ = "claimed" THEN status ELSE @]
         status == IF delivery[w].pc = "landed" THEN "applied" ELSE "failed"
     IN \/ NoFault /\ NextCall(w, status) /\ record(status)
        \/ Fault /\ NextCall(w, status) /\ UNCHANGED entry
        \/ status = "applied" /\ Fault /\ NextCall(w, "failed") /\ record("failed")
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, crashes, effects, unapproved>>

\* `executeLedgered`'s `complete` of the fence, once: by the apply (then `settle`) or by the
\* redelivery that held it (then `reply`). Failing, the entry stays claimed.
Record(w) ==
  /\ delivery[w].pc \in {"record", "rrecord"}
  /\ LET k == KeyOf(w)
         next == IF delivery[w].pc = "record" THEN "settle" ELSE "reply"
     IN /\ Carry(w, next, delivery[w].res)
        /\ \/ /\ NoFault
              /\ fence' = IF Held(k)
                          THEN [fence EXCEPT ![k] = [state |-> "done", res |-> delivery[w].res]]
                          ELSE fence
           \/ Fault /\ UNCHANGED fence
  /\ UNCHANGED <<answer, receipt, stored, owner, entry, crashes, effects, unapproved>>

\* `host.settle` records the result once. When it fails after its effect, the second settlement
\* (`recoverSettlement`) returns the recorded one, so only a failure before it is a step apart.
Settle(w) ==
  /\ delivery[w].pc = "settle"
  /\ LET r == w[1] IN
     \/ /\ NoFault
        /\ IF receipt[r].status = "settled"
           THEN Finish(w, receipt[r].res) /\ UNCHANGED receipt
           ELSE /\ Finish(w, delivery[w].res)
                /\ receipt' = [receipt EXCEPT ![r] =
                                 [status |-> "settled", res |-> delivery[w].res]]
     \/ Fault /\ Goto(w, "seal") /\ UNCHANGED <<answer, receipt>>
  /\ UNCHANGED <<stored, owner, fence, entry, crashes, effects, unapproved>>

\* `interrupted` in phase `seal`: the apply ended here, so its own listing settles the receipt.
\* One step: what it reads (its calls) changes no more. Failing, the answer is the generic notice.
Seal(w) ==
  /\ delivery[w].pc = "seal"
  /\ LET r == w[1]
         res == Listing(r, Rows(w, HasLedger), "ended", owner, HasLedger)
     IN
     \/ /\ NoFault
        /\ IF receipt[r].status = "settled"
           THEN Finish(w, receipt[r].res) /\ UNCHANGED receipt
           ELSE /\ Finish(w, res)
                /\ receipt' = [receipt EXCEPT ![r] = [status |-> "settled", res |-> res]]
     \/ Fault /\ Finish(w, Silent) /\ UNCHANGED receipt
  /\ UNCHANGED <<stored, owner, fence, entry, crashes, effects, unapproved>>

-----------------------------------------------------------------------------
\* `interrupted` in phase `replay`: a delivery that found the receipt started never applies. It
\* reads the plan (its claim), then waits behind the fence or holds it.
Look(w) ==
  /\ delivery[w].pc = "look"
  /\ Go(w, [At(IF Fenced THEN "rfence" ELSE "proof") EXCEPT !.saw = owner])
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, faults, crashes, effects,
                 unapproved>>

ReplayFence(w) ==
  /\ delivery[w].pc = "rfence"
  /\ LET k == KeyOf(w) IN
     \/ /\ NoFault
        /\ \/ fence[k].state = "none" /\ ClaimFence(k) /\ Goto(w, "proof")
           \/ fence[k].state = "done" /\ Carry(w, "reply", fence[k].res) /\ UNCHANGED fence
           \/ Held(k) /\ Goto(w, "rlist") /\ UNCHANGED fence
           \/ /\ fence[k].state = "lapsed" /\ ~Has("noTakeover")
              /\ ClaimFence(k) /\ Goto(w, "proof")
     \/ /\ Fault /\ Goto(w, "rlist")
        /\ (UNCHANGED fence \/ (fence[k].state = "none" /\ ClaimFence(k)))
  /\ UNCHANGED <<answer, receipt, stored, owner, entry, crashes, effects, unapproved>>

\* The listing of a wait that ended, an ended lease, or a fence that failed.
ReplayList(w) ==
  /\ delivery[w].pc = "rlist"
  /\ \/ NoFault /\ Carry(w, "reply", Uncertain(w, delivery[w].saw, HasLedger))
     \/ Fault /\ Carry(w, "reply", Uncertain(w, delivery[w].saw, FALSE))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, effects, unapproved>>

\* `holdingFence`: with the fence held, no call listed and the plan not claimed by this review,
\* nothing ran and nothing will. It lists the calls (kept in `res`; `at` 1 when the ledger
\* answered), then reads the plan's claim.
ProofCalls(w) ==
  /\ delivery[w].pc = "proof"
  /\ LET listed(readable) == Go(w, [delivery[w] EXCEPT !.pc = "proof2",
                                     !.at = IF readable THEN 1 ELSE 0,
                                     !.res.calls = Rows(w, readable)])
     IN \/ NoFault /\ listed(HasLedger)
        \/ Fault /\ listed(FALSE)
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, effects, unapproved>>

ProofClaim(w) ==
  /\ delivery[w].pc = "proof2"
  /\ LET r == w[1]
         rows == delivery[w].res.calls
         listed == delivery[w].at = 1
         next == IF Fenced THEN "rrecord" ELSE "reply"
         proven == \/ listed /\ owner # r /\ \A c \in Calls : rows[c] = "none"
                   \/ HasLedger /\ ~Has("proofReads")
         says(basis, claimedBy) == Carry(w, next, Listing(r, rows, basis, claimedBy, listed))
     IN \/ NoFault /\ says(IF proven THEN "fenced" ELSE "uncertain", owner)
        \/ Fault /\ says("uncertain", delivery[w].saw)
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, effects, unapproved>>

\* `replayResult` (`registry.ts`): a settlement recorded meanwhile wins over the listing.
Reply(w) ==
  /\ delivery[w].pc = "reply"
  /\ Finish(w, IF receipt[w[1]].status = "settled" THEN receipt[w[1]].res ELSE delivery[w].res)
  /\ UNCHANGED <<receipt, stored, owner, fence, entry, faults, crashes, effects, unapproved>>

-----------------------------------------------------------------------------
Applying == {"read", "fence", "list", "own", "call", "run", "landed", "failed", "record", "settle"}

\* The process dies between any two steps: nothing more is written, nobody is answered.
Crash(w) ==
  /\ delivery[w].pc \notin {"new", "done", "dead"} /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1 /\ Go(w, At("dead"))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, faults, effects, unapproved>>

\* The apply ends without a result (a defect, or the step is interrupted) in a live process: the
\* running call and the fence stay claimed, and the receipt is sealed. An interruption during
\* `settle` waits for the settlement, and seals once it failed or took 5 s.
Interrupt(w) ==
  /\ delivery[w].pc \in Applying /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1 /\ Go(w, At("seal"))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, faults, effects, unapproved>>

\* `ToolPlanBuilder.finish` of a redelivered script that staged other calls this time, under the
\* same plan id: `put` answers a conflict, or, without its compare, overwrites the plan.
Restage ==
  /\ ~Has("putCompares") /\ stored = "reviewed"
  /\ stored' = "other"
  /\ UNCHANGED <<delivery, answer, receipt, owner, fence, entry, faults, crashes, effects,
                 unapproved>>

Next ==
  \/ \E w \in Deliveries :
       \/ Start(w) \/ Validate(w) \/ Invalid(w) \/ Take(w)
       \/ Read(w) \/ ApplyFence(w) \/ List(w) \/ Own(w)
       \/ Call(w) \/ Run(w) \/ Return(w) \/ Record(w) \/ Settle(w) \/ Seal(w)
       \/ Look(w) \/ ReplayFence(w) \/ ReplayList(w)
       \/ ProofCalls(w) \/ ProofClaim(w) \/ Reply(w)
       \/ Crash(w) \/ Interrupt(w)
  \/ \E k \in Keys : Lapse(k)
  \/ Restage

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
Statuses == {"none", "applied", "failed", "skipped", "not_run", "unknown"}
IsResult(res) == res.again \in BOOLEAN /\ \A c \in Calls : res.calls[c] \in Statuses

TypeOK ==
  /\ stored \in {"reviewed", "other"} /\ owner \in Reviews \cup {"nobody"}
  /\ faults \in 0 .. MaxFaults /\ crashes \in 0 .. MaxCrashes /\ unapproved \in BOOLEAN
  /\ \A w \in Deliveries : IsResult(answer[w]) /\ IsResult(delivery[w].res)
  /\ \A r \in Reviews : receipt[r].status \in {"accepted", "started", "settled"}
  /\ \A k \in Keys :
       /\ fence[k].state \in {"none", "live", "lapsed", "done"}
       /\ \A c \in Calls : entry[k][c] \in {"none", "claimed", "applied", "failed"}

\* "A plan is applied at most once" (`ToolPlanStore.claim`): no call's effect lands twice, and no
\* two reviews both apply the plan.
AppliedAtMostOnce ==
  /\ \A r \in Reviews : \A c \in Calls : effects[r][c] <= 1
  /\ \A r, o \in Reviews :
       r = o \/ (\A c \in Calls : effects[r][c] = 0) \/ (\A c \in Calls : effects[o][c] = 0)

\* "Yolk then runs exactly those recorded calls": what lands is the plan the person reviewed (its
\* digest) and a call they selected.
OnlyApprovedRuns == ~unapproved

\* What a review's answers and its settled receipt say.
Said(r) == {answer[w] : w \in {d \in Deliveries : d[1] = r}} \cup {receipt[r].res}

\* "`not_run` only when provable", "nothing ran and nothing will": a call a review lists as not run
\* never ran for it, nor does later, and one it lists as applied did. `unknown` and `failed` prove
\* nothing: a failed call's effect may have landed (its answer was lost).
ListingsAreTrue ==
  \A r \in Reviews : \A res \in Said(r) : \A c \in Calls :
    /\ res.calls[c] \in {"not_run", "skipped"} => effects[r][c] = 0
    /\ res.calls[c] = "applied" => effects[r][c] > 0

\* "The plan is unchanged and can still be applied": a review that says so never claims the plan.
StillReviewable == \A r \in Reviews : \A res \in Said(r) : res.again => owner # r
=============================================================================
