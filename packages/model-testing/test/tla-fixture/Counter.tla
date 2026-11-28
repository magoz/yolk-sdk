---- MODULE Counter ----
\* A toy for the TLA+ chart tests (`packages/model-testing/test/tla.checker.test.ts`): a counter
\* that steps up to 3, or, in fast mode, jumps from 0 to 3; 3 breaks `Small`, and nothing leaves it
\* (a deadlock, which the chart's dump must not stop at).
EXTENDS Naturals

VARIABLES x, mode

vars == <<x, mode>>

Init == x = 0 /\ mode \in {"slow", "fast"}

Inc == x < 3 /\ x' = x + 1 /\ UNCHANGED mode

Jump == mode = "fast" /\ x = 0 /\ x' = 3 /\ UNCHANGED mode

Reset == x > 0 /\ x < 3 /\ x' = 0 /\ UNCHANGED mode

Next == Inc \/ Jump \/ Reset

Spec == Init /\ [][Next]_vars

Small == x < 3
====
