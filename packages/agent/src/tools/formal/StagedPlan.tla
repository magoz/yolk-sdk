---------------------------- MODULE StagedPlan ----------------------------
(****************************************************************************)
(* Staged tool plans (ADR 0005): a script staged a plan of two calls, a     *)
(* person approved it in one or two reviews, and each approved review is    *)
(* delivered once or twice (a queue redelivers a step, also while the first *)
(* delivery still runs). The promise is the ADR's: the plan is applied at   *)
(* most once, only as approved, and no answer denies what ran or offers a   *)
(* plan another review owned.                                               *)
(*                                                                          *)
(* Each action names the function it stands for (`plan-runtime.ts` unless   *)
(* said otherwise). One store operation or one external call is one step:   *)
(* deliveries are separate processes and interleave between any two. A      *)
(* store operation can fail before its effect or after it, and so can an    *)
(* external call (its effect lands, its answer is lost). Any read can fail. *)
(*                                                                          *)
(* Each configuration removes guards (`Removed`) and says what breaks, or   *)
(* which other guard still carries the promise. Bounds: two reviews, the    *)
(* first delivered twice, one fault and one crash or interruption, unless   *)
(* it says otherwise.                                                       *)
(*                                                                          *)
(* No liveness: the ADR promises none. A crashed apply is never resumed;    *)
(* `unknown` is its truthful end.                                           *)
(*                                                                          *)
(* Assumed of the host, as its contracts document:                          *)
(* - `ToolPlanStore`: `put` inserts or compares, and never changes a stored *)
(*   plan or its claim; `claim` is one conditional update, never released;  *)
(*   claimed plans are kept (retention).                                    *)
(* - `ToolLedgerStore`: `claim` inserts when absent and never hands an      *)
(*   entry over, `complete` records once. Every delivery of a review uses   *)
(*   one ledger scope, and entries live as long as the receipt. Review call *)
(*   ids are unique within a ledger scope: two reviews under one id would   *)
(*   share a fence and its calls' entries, and one would replay the other's *)
(*   result.                                                                *)
(* - The ledger policy is pure: asked the same thing twice, it answers the  *)
(*   same.                                                                  *)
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
  Ledgered,     \* what the ledger policy (`isLedgered`) ledgers of the staged tool: a call it is
                \* told writes ("write", `readCall: false`), one it is not told about ("untold")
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
  "failedKept",   \* a call whose entry records a failure is not tried again
  "ledgeredOnly", \* only a ledgered tool's missing entry proves its call never started
  "samePolicy",   \* the seal asks the policy what the dispatch asked it (`ledgerPolicyInput`)
  "listsUnread",  \* a listing whose plan or selection could not be read lists what it knows
  "againRead",    \* "it can still be applied" is said only once a read found the plan unclaimed
  "selection",    \* apply passes over the calls the person unticked
  "digest",       \* apply refuses a plan with another digest than the reviewed one
  "putCompares",  \* `ToolPlanStore.put` never overwrites a stored plan with another
  "putKeepsClaim" \* `ToolPlanStore.put` of the stored plan again keeps its claim
}

ASSUME /\ Removed \subseteq Guards /\ Redelivered \subseteq Reviews
       /\ Ledgered \subseteq {"write", "untold"}

Has(guard) == guard \notin Removed

Calls == {1, 2}
Selected == [first |-> {1, 2}, second |-> {2}]
Deliveries == (Reviews \X {1}) \cup (Redelivered \X {2})
Scopes == IF Has("oneScope") THEN {1} ELSE {1, 2}

\* `<<review, scope>>`: the ledger entries (the fence and the calls) a delivery reaches.
KeyOf(w) == <<w[1], IF Has("oneScope") THEN 1 ELSE w[2]>>
Keys == Reviews \X Scopes

Fenced == HasLedger /\ Has("fence")
\* Two decisions: `executeRegistration` when it dispatches the call, and the seal's (`ledgered`).
CallsLedgered == HasLedger /\ "write" \in Ledgered
SealSaysLedgered ==
  \/ ~Has("ledgeredOnly")
  \/ (IF Has("samePolicy") THEN "write" ELSE "untold") \in Ledgered

\* A result: each call's status ("none": not listed); whether it lists calls at all (`lists`); and
\* what it says of the plan: a new review can apply it (`open`), this review never claimed it
\* (`notMine`: `maybeReviewAgain`, and the fenced listing), another one did (`owned`), or nothing.
\* `Silent` is a `ToolError`, the generic notice, or no answer.
Silent == [calls |-> [c \in Calls |-> "none"], lists |-> FALSE, says |-> "nothing"]

\* `refusedResult`: "This review of plan … applied nothing".
Refused(r, says) ==
  [calls |-> [c \in Calls |-> IF c \in Selected[r] THEN "not_run" ELSE "skipped"],
   lists |-> TRUE, says |-> says]

VARIABLES
  delivery,   \* per delivery: `pc`, the call it is `at`, its result so far, the claim it `saw`,
              \* the plan it read (`copy`), and which of the plan and the selection it could read
  answer,     \* per delivery, the result it returned to the model
  receipt,    \* per review, its receipt: accepted, started or settled, and the settled result
  stored,     \* the plan under the plan's id: "reviewed", or "other" once overwritten
  owner,      \* the plan's `claimedBy`: a review (its one submission), or "nobody"
  fence,      \* per key, the review call's ledger entry: none, live, lapsed or done, and its result
  entry,      \* per key and call, the applied call's ledger entry
  faults, crashes,
  \* Ghosts the promises read.
  tries,      \* per review and call, how often the tool was called, landing or not
  effects,    \* per review and call, whether an external effect landed
  unapproved, \* a call was tried, landing or not, that the review's person had not approved
  overclaimed \* an answer was formed saying the plan can be applied while a review owned it

ghosts == <<tries, effects, unapproved, overclaimed>>
vars == <<delivery, answer, receipt, stored, owner, fence, entry, faults, crashes, ghosts>>

Idle == [pc |-> "new", at |-> 0, res |-> Silent, saw |-> "nobody", copy |-> "reviewed",
         knows |-> {"plan", "selection"}]
At(pc) == [Idle EXCEPT !.pc = pc]

Init ==
  /\ delivery = [w \in Deliveries |-> Idle]
  /\ answer = [w \in Deliveries |-> Silent]
  /\ receipt = [r \in Reviews |-> [status |-> "accepted", res |-> Silent]]
  /\ stored = "reviewed" /\ owner = "nobody"
  /\ fence = [k \in Keys |-> [state |-> "none", res |-> Silent]]
  /\ entry = [k \in Keys |-> [c \in Calls |-> "none"]]
  /\ faults = 0 /\ crashes = 0
  /\ tries = [r \in Reviews |-> [c \in Calls |-> 0]]
  /\ effects = [r \in Reviews |-> [c \in Calls |-> FALSE]]
  /\ unapproved = FALSE /\ overclaimed = FALSE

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

\* Several operations of one step fail: those of `lost`.
Losing(lost) == faults + Cardinality(lost) <= MaxFaults /\ faults' = faults + Cardinality(lost)

\* The ledger's `list` of the review's calls: each entry's status, "none" without an entry.
\* `readable`: the ledger answered.
Rows(w, readable) ==
  [c \in Calls |-> IF ~readable THEN "none"
                   ELSE IF entry[KeyOf(w)][c] = "claimed" THEN "unknown" ELSE entry[KeyOf(w)][c]]

\* `listing`: an entry gives its call's status; a call without one is `not_run` only when that is
\* proven (`neverRuns`), else `unknown`. Without the plan only the selected calls can be listed,
\* without the selection all of them, and without both only those with an entry.
Listing(r, rows, basis, claimedBy, readable, knows) ==
  LET both == knows = {"plan", "selection"}
      neverRuns ==
        \/ claimedBy \notin {"nobody", r}
        \/ basis = "fenced"
        \/ basis = "ended" /\ readable /\ "plan" \in knows /\ SealSaysLedgered
      guess == IF neverRuns THEN "not_run" ELSE "unknown"
      status(c) ==
        IF "selection" \in knows /\ c \notin Selected[r]
        THEN (IF "plan" \in knows THEN "skipped" ELSE "none")
        ELSE IF rows[c] # "none" THEN rows[c]
        ELSE IF knows = {} \/ (~both /\ ~Has("listsUnread")) THEN "none"
        ELSE guess
  IN [calls |-> [c \in Calls |-> status(c)], lists |-> knows # {},
      says |-> IF claimedBy \notin {"nobody", r} THEN "owned"
               ELSE IF basis = "fenced" THEN "notMine" ELSE "nothing"]

\* The listing of an apply that may still run.
Uncertain(w, claimedBy, readable) ==
  Listing(w[1], Rows(w, readable), "uncertain", claimedBy, readable, delivery[w].knows)

-----------------------------------------------------------------------------
\* `executeInteractionTool` (`registry.ts`): the receipt is read first. Until the receipt is
\* started, a read that fails answers a `ToolError`: this delivery dispatched nothing.
Start(w) ==
  /\ delivery[w].pc = "new"
  /\ \/ /\ NoFault
        /\ CASE receipt[w[1]].status = "accepted" -> Goto(w, "validate") /\ UNCHANGED answer
             [] receipt[w[1]].status = "started" -> Goto(w, "look") /\ UNCHANGED answer
             [] OTHER -> Finish(w, receipt[w[1]].res)
     \/ Fault /\ Finish(w, Silent)
  /\ UNCHANGED <<receipt, stored, owner, fence, entry, crashes, ghosts>>

\* `validateCall` and `validateSelection` (`plan-review.ts`) load the plan (`load`): the reviewed
\* digest, unclaimed. The later of the two reads decides.
Validate(w) ==
  /\ delivery[w].pc = "validate"
  /\ \/ /\ NoFault /\ UNCHANGED answer
        /\ Goto(w, IF owner = "nobody" /\ (stored = "reviewed" \/ ~Has("digest"))
                   THEN "take" ELSE "invalid")
     \/ Fault /\ Finish(w, Silent)
  /\ UNCHANGED <<receipt, stored, owner, fence, entry, crashes, ghosts>>

\* A failed validation reads the receipt again: another delivery may have started or settled it.
Invalid(w) ==
  /\ delivery[w].pc = "invalid"
  /\ \/ /\ NoFault
        /\ CASE receipt[w[1]].status = "accepted" -> Finish(w, Silent)
             [] receipt[w[1]].status = "started" -> Goto(w, "look") /\ UNCHANGED answer
             [] OTHER -> Finish(w, receipt[w[1]].res)
     \/ Fault /\ Finish(w, Silent)
  /\ UNCHANGED <<receipt, stored, owner, fence, entry, crashes, ghosts>>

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
  /\ UNCHANGED <<stored, owner, fence, entry, crashes, ghosts>>

-----------------------------------------------------------------------------
\* `apply`, before the fence: reads the started receipt and the plan, checks the plan's digest, and
\* refuses a plan it finds another review owns.
AfterRead == IF Fenced /\ Has("fenceFirst") THEN "fence" ELSE "own"

\* `refusedByOutage`: a read of the receipt or the plan, or the fence, failed before this review
\* claimed the plan. What the answer says of the plan rests on a read of its own (`Again`).
Say(w, says) ==
  /\ Carry(w, "settle", Refused(w[1], says))
  /\ overclaimed' = (overclaimed \/ (says = "open" /\ owner # "nobody"))
Outage(w) ==
  IF Has("againRead") THEN Goto(w, "again") /\ UNCHANGED overclaimed ELSE Say(w, "open")

Read(w) ==
  /\ delivery[w].pc = "read"
  /\ \/ /\ NoFault /\ UNCHANGED overclaimed
        /\ IF stored = "reviewed" \/ ~Has("digest")
           THEN IF owner \in {"nobody", w[1]}
                THEN Go(w, [At(AfterRead) EXCEPT !.copy = stored])
                ELSE Carry(w, "settle", Refused(w[1], "owned"))
           ELSE Carry(w, "settle", Refused(w[1], "nothing"))
     \/ Fault /\ Outage(w)
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, tries, effects,
                 unapproved>>

\* `refusedByOutage`'s `load`: `reviewAgain` when the plan is intact and unclaimed, the reason when
\* it is not, `maybeReviewAgain` when this read fails too, or does not answer in time. A claim that
\* lands after it, before the answer is settled or read, is a later claim: the answer says "when
\* last read".
Again(w) ==
  /\ delivery[w].pc = "again"
  /\ \/ NoFault /\ Say(w, IF stored # "reviewed" \/ owner = w[1] THEN "nothing"
                            ELSE IF owner = "nobody" THEN "open" ELSE "owned")
     \/ Fault /\ Say(w, "notMine")
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, tries, effects,
                 unapproved>>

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
     \/ /\ NoFault /\ UNCHANGED overclaimed
        /\ \/ fence[k].state = "none" /\ ClaimFence(k) /\ enter
           \* Recorded: its result is replayed.
           \/ /\ fence[k].state = "done"
              /\ Carry(w, "settle", fence[k].res) /\ UNCHANGED fence
           \* In flight until the wait ends, or its lease ended: listed, never run.
           \/ Held(k) /\ Goto(w, "list") /\ UNCHANGED fence
           \/ /\ fence[k].state = "lapsed" /\ ~Has("noTakeover")
              /\ ClaimFence(k) /\ enter
     \* `unavailable`: refused.
     \/ /\ Fault /\ Outage(w)
        /\ (UNCHANGED fence \/ (fence[k].state = "none" /\ ClaimFence(k)))
  /\ UNCHANGED <<answer, receipt, stored, owner, entry, crashes, tries, effects,
                 unapproved>>

\* The lease of an entry without an outcome ends: its holder died, stalled or missed heartbeats. A
\* later heartbeat only makes a waiter's listing come at the end of its wait instead.
Lapse(k) ==
  /\ fence[k].state = "live"
  /\ fence' = [fence EXCEPT ![k].state = "lapsed"]
  /\ UNCHANGED <<delivery, answer, receipt, stored, owner, entry, faults, crashes, ghosts>>

\* `uncertain` in `apply`: the listing behind a fence this apply did not get.
List(w) ==
  /\ delivery[w].pc = "list"
  /\ \/ NoFault /\ Carry(w, "settle", Uncertain(w, "nobody", HasLedger))
     \/ Fault /\ Carry(w, "settle", Uncertain(w, "nobody", FALSE))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, ghosts>>

\* The calls the apply runs: the plan's calls in staged order, passing over the unticked ones.
Runs(r) == IF Has("selection") THEN Selected[r] ELSE Calls
FirstCall(r) == CHOOSE c \in Runs(r) : \A o \in Runs(r) : c <= o

\* `store.claim`: the plan's single-use claim, before any call.
Own(w) ==
  /\ delivery[w].pc = "own"
  /\ LET r == w[1]
         out == IF Fenced /\ Has("fenceFirst") THEN "record" ELSE "settle"
         begin == Go(w, [delivery[w] EXCEPT
                           !.pc = IF Fenced /\ ~Has("fenceFirst") THEN "fence" ELSE "call",
                           !.at = FirstCall(r), !.res = Refused(r, "nothing")])
     IN
     \/ /\ NoFault
        /\ CASE owner = "nobody" \/ (owner # r /\ ~Has("planClaim")) -> owner' = r /\ begin
             [] owner = r ->
                /\ UNCHANGED owner
                /\ IF Has("sameRefused")
                   THEN Carry(w, out, Uncertain(w, "nobody", HasLedger))
                   ELSE begin
             [] OTHER -> Carry(w, out, Refused(r, "owned")) /\ UNCHANGED owner
     \* "It may now be locked against other reviews."
     \/ /\ Fault /\ Carry(w, out, Refused(r, "nothing"))
        /\ (UNCHANGED owner \/ (owner = "nobody" /\ owner' = r))
  /\ UNCHANGED <<answer, receipt, stored, fence, entry, crashes, ghosts>>

-----------------------------------------------------------------------------
\* The selected calls run one at a time, in staged order. A call that fails stops the apply or not
\* (`onFailure`, either one here); the calls it does not reach stay `not_run`.
AfterCalls == IF Fenced THEN "record" ELSE "settle"

NextCall(w, status) ==
  LET c == delivery[w].at
      later == {o \in Runs(w[1]) : o > c}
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
             ELSE IF entry[k][c] = "failed" /\ ~Has("failedKept")
             THEN Goto(w, "run") /\ UNCHANGED entry
             ELSE /\ NextCall(w, IF entry[k][c] = "applied" THEN "applied" ELSE "failed")
                  /\ UNCHANGED entry
       \* The ledger is unavailable: the call is not run.
       \/ /\ Fault /\ NextCall(w, "failed")
          /\ (UNCHANGED entry \/ (entry[k][c] = "none" /\ claim))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, crashes, ghosts>>

\* The tool's `execute`, an external call: its effect lands, or it fails without one.
Run(w) ==
  /\ delivery[w].pc = "run"
  /\ LET r == w[1]
         c == delivery[w].at
     IN
     /\ unapproved' = (unapproved \/ c \notin Selected[r] \/ delivery[w].copy # "reviewed")
     /\ tries' = [tries EXCEPT ![r][c] = IF @ = 2 THEN 2 ELSE @ + 1]
     /\ \/ /\ NoFault /\ Goto(w, "landed") /\ effects' = [effects EXCEPT ![r][c] = TRUE]
        \/ /\ Fault /\ Goto(w, "failed") /\ UNCHANGED effects
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, overclaimed>>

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
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, crashes, ghosts>>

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
  /\ UNCHANGED <<answer, receipt, stored, owner, entry, crashes, ghosts>>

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
  /\ UNCHANGED <<stored, owner, fence, entry, crashes, ghosts>>

\* `interrupted` in phase `seal`: the apply ended here, so its own listing settles the receipt.
\* One step: what it reads (its calls) changes no more. Each of its reads can fail; when the
\* settlement fails, the answer is the generic notice.
Seal(w) ==
  /\ delivery[w].pc = "seal"
  /\ \E lost \in SUBSET {"plan", "selection", "calls", "settle"} :
       LET r == w[1]
           readable == HasLedger /\ "calls" \notin lost
           claimedBy == IF "plan" \in lost THEN "nobody" ELSE owner
           res == Listing(r, Rows(w, readable), "ended", claimedBy, readable,
                          {"plan", "selection"} \ lost)
       IN
       /\ Losing(lost)
       /\ CASE "settle" \in lost -> Finish(w, Silent) /\ UNCHANGED receipt
            [] receipt[r].status = "settled" -> Finish(w, receipt[r].res) /\ UNCHANGED receipt
            [] OTHER ->
               /\ Finish(w, res)
               /\ receipt' = [receipt EXCEPT ![r] = [status |-> "settled", res |-> res]]
  /\ UNCHANGED <<stored, owner, fence, entry, crashes, ghosts>>

-----------------------------------------------------------------------------
\* `interrupted` in phase `replay`: a delivery that found the receipt started never applies. It
\* reads the plan (and its claim) and the receipt's selection, either of which can fail, then waits
\* behind the fence or holds it.
Look(w) ==
  /\ delivery[w].pc = "look"
  /\ \E lost \in SUBSET {"plan", "selection"} :
       /\ Losing(lost)
       /\ Go(w, [At(IF Fenced THEN "rfence" ELSE "proof") EXCEPT
                  !.saw = IF "plan" \in lost THEN "nobody" ELSE owner,
                  !.knows = {"plan", "selection"} \ lost])
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, ghosts>>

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
  /\ UNCHANGED <<answer, receipt, stored, owner, entry, crashes, ghosts>>

\* The listing of a wait that ended, an ended lease, or a fence that failed.
ReplayList(w) ==
  /\ delivery[w].pc = "rlist"
  /\ \/ NoFault /\ Carry(w, "reply", Uncertain(w, delivery[w].saw, HasLedger))
     \/ Fault /\ Carry(w, "reply", Uncertain(w, delivery[w].saw, FALSE))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, ghosts>>

\* `holdingFence`: with the fence held, the plan and the selection known, no call listed and the
\* plan not claimed by this review, nothing ran and nothing will. It lists the calls (kept in
\* `res`; `at` 1 when the ledger answered), then reads the plan and its claim again: what this read
\* finds stands in for a first one (`Look`) that failed.
ProofCalls(w) ==
  /\ delivery[w].pc = "proof"
  /\ LET listed(readable) == Go(w, [delivery[w] EXCEPT !.pc = "proof2",
                                     !.at = IF readable THEN 1 ELSE 0,
                                     !.res.calls = Rows(w, readable)])
     IN \/ NoFault /\ listed(HasLedger)
        \/ Fault /\ listed(FALSE)
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, ghosts>>

ProofClaim(w) ==
  /\ delivery[w].pc = "proof2"
  /\ LET r == w[1]
         rows == delivery[w].res.calls
         again == delivery[w].knows \cup {"plan"}
         listed == delivery[w].at = 1
         next == IF Fenced THEN "rrecord" ELSE "reply"
         proven == /\ HasLedger /\ again = {"plan", "selection"}
                   /\ \/ listed /\ owner # r /\ \A c \in Calls : rows[c] = "none"
                      \/ ~Has("proofReads")
         says(basis, claimedBy, knows) ==
           Carry(w, next, Listing(r, rows, basis, claimedBy, listed, knows))
     IN \/ NoFault /\ says(IF proven THEN "fenced" ELSE "uncertain", owner, again)
        \/ Fault /\ says("uncertain", delivery[w].saw, delivery[w].knows)
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, crashes, ghosts>>

\* `replayResult` (`registry.ts`): a settlement recorded meanwhile wins over the listing.
Reply(w) ==
  /\ delivery[w].pc = "reply"
  /\ \/ /\ NoFault
        /\ Finish(w, IF receipt[w[1]].status = "settled" THEN receipt[w[1]].res
                     ELSE delivery[w].res)
     \/ Fault /\ Finish(w, delivery[w].res)
  /\ UNCHANGED <<receipt, stored, owner, fence, entry, crashes, ghosts>>

-----------------------------------------------------------------------------
Applying == {"read", "again", "fence", "list", "own", "call", "run", "landed", "failed", "record",
             "settle"}

\* The process dies between any two steps: nothing more is written, nobody is answered.
Crash(w) ==
  /\ delivery[w].pc \notin {"new", "done", "dead"} /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1 /\ Go(w, At("dead"))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, faults, ghosts>>

\* The apply ends without a result (a defect, or the step is interrupted) in a live process: the
\* running call and the fence stay claimed, and the receipt is sealed. An interruption during
\* `settle` waits for the settlement, and seals once it failed or took 5 s.
Interrupt(w) ==
  /\ delivery[w].pc \in Applying /\ crashes < MaxCrashes
  /\ crashes' = crashes + 1 /\ Go(w, At("seal"))
  /\ UNCHANGED <<answer, receipt, stored, owner, fence, entry, faults, ghosts>>

\* `ToolPlanBuilder.finish` of a redelivered script: `put` of the same plan again changes nothing,
\* of another under the same plan id answers a conflict. Without its compare the other plan
\* overwrites the stored one, whose claim stays; a `put` that writes the row again loses the claim.
Restage ==
  /\ \/ ~Has("putCompares") /\ stored' = "other" /\ UNCHANGED owner
     \/ ~Has("putKeepsClaim") /\ owner' = "nobody" /\ UNCHANGED stored
  /\ UNCHANGED <<delivery, answer, receipt, fence, entry, faults, crashes, ghosts>>

Next ==
  \/ \E w \in Deliveries :
       \/ Start(w) \/ Validate(w) \/ Invalid(w) \/ Take(w)
       \/ Read(w) \/ Again(w) \/ ApplyFence(w) \/ List(w) \/ Own(w)
       \/ Call(w) \/ Run(w) \/ Return(w) \/ Record(w) \/ Settle(w) \/ Seal(w)
       \/ Look(w) \/ ReplayFence(w) \/ ReplayList(w)
       \/ ProofCalls(w) \/ ProofClaim(w) \/ Reply(w)
       \/ Crash(w) \/ Interrupt(w)
  \/ \E k \in Keys : Lapse(k)
  \/ Restage

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
Statuses == {"none", "applied", "failed", "skipped", "not_run", "unknown"}
IsResult(res) ==
  /\ res.says \in {"nothing", "notMine", "owned", "open"} /\ res.lists \in BOOLEAN
  /\ \A c \in Calls : res.calls[c] \in Statuses

TypeOK ==
  /\ stored \in {"reviewed", "other"} /\ owner \in Reviews \cup {"nobody"}
  /\ faults \in 0 .. MaxFaults /\ crashes \in 0 .. MaxCrashes 
  /\ unapproved \in BOOLEAN /\ overclaimed \in BOOLEAN
  /\ \A w \in Deliveries : IsResult(answer[w]) /\ IsResult(delivery[w].res)
  /\ \A r \in Reviews : receipt[r].status \in {"accepted", "started", "settled"}
  /\ \A k \in Keys :
       /\ fence[k].state \in {"none", "live", "lapsed", "done"}
       /\ \A c \in Calls : entry[k][c] \in {"none", "claimed", "applied", "failed"}

\* "A plan is applied at most once" (`ToolPlanStore.claim`): no selected call is tried twice, and
\* no two reviews both try calls. About attempts, not effects: nothing lets a call run again after
\* a failure, whose effect may have landed with its answer lost. A ledgered call runs "at most once
\* per key" and a recorded `ToolError` is returned with "no run" (`src/tools/README.md`); "the
\* apply is never run twice" (the tools guide).
AppliedAtMostOnce ==
  /\ \A r \in Reviews : \A c \in Calls : tries[r][c] <= 1
  /\ \A r, o \in Reviews :
       r = o \/ (\A c \in Calls : tries[r][c] = 0) \/ (\A c \in Calls : tries[o][c] = 0)

\* "Yolk then runs exactly those recorded calls": what is tried, landing or not, is of the plan the
\* person reviewed (its digest) and a call they selected.
OnlyApprovedRuns == ~unapproved

\* What a review's answers and its settled receipt say.
Said(r) == {answer[w] : w \in {d \in Deliveries : d[1] = r}} \cup {receipt[r].res}

\* "`not_run` only when provable", "nothing ran and nothing will": a call a review lists as not run
\* was never tried for it, nor is later, and the effect of one it lists as applied landed. `unknown`
\* and `failed` prove nothing: a failed call's effect may have landed (its answer was lost).
ListingsAreTrue ==
  \A r \in Reviews : \A res \in Said(r) : \A c \in Calls :
    /\ res.calls[c] \in {"not_run", "skipped"} => tries[r][c] = 0
    /\ res.calls[c] = "applied" => effects[r][c]

\* "Never an empty listing": a listing names every selected call, unless neither the plan nor the
\* selection could be read, which it then says.
ListingsAreComplete ==
  \A r \in Reviews : \A res \in Said(r) :
    res.lists => \A c \in Selected[r] : res.calls[c] # "none"

\* "It can still be applied": true when the answer is formed, at the read it rests on. A review that
\* claims the plan after that read does not make it false: the answer says "when last read".
StillReviewable == ~overclaimed

\* An outage before the plan's claim, and the fence's proof, leave the plan to other reviews: a
\* review that says it did not claim the plan never does. One that names another owner is right.
LeavesThePlan ==
  \A r \in Reviews : \A res \in Said(r) :
    /\ res.says \in {"open", "notMine", "owned"} => owner # r
    /\ res.says = "owned" => owner # "nobody"
=============================================================================
