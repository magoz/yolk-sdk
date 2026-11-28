----------------------------- MODULE RunObject -----------------------------
(***************************************************************************)
(* Two writers of one run object (`WorkflowRun`, `durable-object.ts`) that  *)
(* the hook claims rest on: `startNew`, which creates the run at most once, *)
(* and `armAlarm`, which arms the object's alarm, the guard that replays a  *)
(* run whose object restarted during a step or a hook claim. A Durable      *)
(* Object runs one JS turn at a time: the synchronous code between two      *)
(* awaits is one action, and calls made in one turn interleave at their     *)
(* awaits. Each action names the function it stands for.                    *)
(*                                                                         *)
(* `Wakes` are the `armAlarm` calls of one turn, from either caller: the    *)
(* host's `wakeAt` (a step's guard, a sleep, a hook claim's guard) and the  *)
(* alarm handler's re-arm (`alarm`: the guard through `wake`, then the      *)
(* earliest pending sleep). `Init`'s `alarm = Unset` is also the alarm a    *)
(* firing handler sees: Cloudflare clears it before `alarm()` runs          *)
(* (`getAlarm()` reads null there until `setAlarm` is called again).        *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Wakes,        \* the wake-up times asked in one turn (`wakeAt`, or the alarm handler's re-arm)
  \* Guards: TRUE in the code. A configuration sets one FALSE to show what it carries.
  OneTurnStart, \* `startNew` reads and creates the run with no await between them
  AlarmChain    \* `armAlarm` calls run one at a time (`this.alarms`)

None == "none"
Unset == 0  \* no alarm (times are 1 and up)

\* `startNew` calls on one run id, with each caller's workflow and arguments: the first caller,
\* its retry (the same input) and another caller.
Input == [first |-> "x", retry |-> "x", other |-> "y"]
Callers == DOMAIN Input

VARIABLES
  run,      \* the run the object holds (`wf_run`): None, or the input it was created with
  started,  \* per caller: None, "read" (between its read and its create), or its answer
  seen,     \* per caller, the run its read saw
  alarm,    \* the object's alarm (`getAlarm`): Unset, or a time
  armed,    \* per wake: "idle", "read" (awaiting `getAlarm`), or "done"
  current   \* per wake, the alarm its `getAlarm` read

vars == <<run, started, seen, alarm, armed, current>>

Init ==
  /\ run = None /\ started = [c \in Callers |-> None] /\ seen = [c \in Callers |-> None]
  /\ alarm = Unset /\ armed = [t \in Wakes |-> "idle"] /\ current = [t \in Wakes |-> Unset]

\* The answer `startNew` gives for the run it read.
Answer(c, existing) ==
  IF existing = None THEN "created"
  ELSE IF existing = Input[c] THEN "alreadyStarted" ELSE "taken"

\* `startNew`: `readRun`, then `createRun` and `kick` in the same turn.
StartNew(c) ==
  /\ OneTurnStart /\ started[c] = None
  /\ started' = [started EXCEPT ![c] = Answer(c, run)]
  /\ run' = IF run = None THEN Input[c] ELSE run
  /\ UNCHANGED <<seen, alarm, armed, current>>

\* The same with an await between the read and the create (`OneTurnStart` off).
StartRead(c) ==
  /\ ~OneTurnStart /\ started[c] = None
  /\ started' = [started EXCEPT ![c] = "read"]
  /\ seen' = [seen EXCEPT ![c] = run]
  /\ UNCHANGED <<run, alarm, armed, current>>

\* `createRun` inserts the single row (`id = 1`): a second insert throws, failing the call.
StartCreate(c) ==
  /\ started[c] = "read"
  /\ IF seen[c] # None
     THEN /\ started' = [started EXCEPT ![c] = Answer(c, seen[c])]
          /\ UNCHANGED run
     ELSE IF run = None
     THEN /\ started' = [started EXCEPT ![c] = "created"]
          /\ run' = Input[c]
     ELSE /\ started' = [started EXCEPT ![c] = "error"]
          /\ UNCHANGED run
  /\ UNCHANGED <<seen, alarm, armed, current>>

\* `armAlarm(time)`: once the call before it ended (`AlarmChain`), `await getAlarm()`...
AlarmRead(t) ==
  /\ armed[t] = "idle"
  /\ AlarmChain => \A other \in Wakes : armed[other] # "read"
  /\ armed' = [armed EXCEPT ![t] = "read"]
  /\ current' = [current EXCEPT ![t] = alarm]
  /\ UNCHANGED <<run, started, seen, alarm>>

\* ...then `setAlarm(time)` when no alarm was set or it was later.
AlarmSet(t) ==
  /\ armed[t] = "read"
  /\ armed' = [armed EXCEPT ![t] = "done"]
  /\ alarm' = IF current[t] = Unset \/ current[t] > t THEN t ELSE alarm
  /\ UNCHANGED <<run, started, seen, current>>

Next ==
  \/ \E c \in Callers : StartNew(c) \/ StartRead(c) \/ StartCreate(c)
  \/ \E t \in Wakes : AlarmRead(t) \/ AlarmSet(t)

Spec == Init /\ [][Next]_vars

TypeOK ==
  /\ run \in {None} \cup {Input[c] : c \in Callers}
  /\ \A c \in Callers : started[c] \in {None, "read", "created", "alreadyStarted", "taken", "error"}
  /\ alarm \in {Unset} \cup Wakes

\* `startNew` creates the run at most once, and every caller learns what the object holds: its own
\* run (`created`, `alreadyStarted` for the same input) or another (`taken`), never an error.
StartNewAnswers ==
  /\ Cardinality({c \in Callers : started[c] = "created"}) <= 1
  /\ \A c \in Callers :
       /\ started[c] # "error"
       /\ started[c] = "alreadyStarted" => run = Input[c]
       /\ started[c] = "taken" => run # Input[c]

\* `wakeAt` (`ExecutionHost`): "Arm a wake-up (an alarm) no later than `time`". Once a call ended,
\* the alarm is set no later than its time.
AlarmNoLaterThanAsked ==
  \A t \in Wakes : armed[t] = "done" => (alarm # Unset /\ alarm <= t)
=============================================================================
