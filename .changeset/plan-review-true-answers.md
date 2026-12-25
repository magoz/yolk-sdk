---
'@yolk-sdk/agent': patch
---

Fix three answers of a staged plan's review that said more, or less, than was known. None of them applied a plan twice.

- A review stopped by an outage (the receipt or the plan could not be read, or its ledger entry not claimed) said the plan "is unchanged and can still be applied" although another review could own it. It now reads the plan again and says so only when it found the plan unclaimed, gives the reason when it is not, and says "if no other review did" when that read fails too. Refusals now end with "Nothing was applied by this review.", and a plan another review claimed is reported as "already claimed by a review" instead of "already reviewed and applied". Code that matches these texts needs an update.
- An interrupted review could list a call that ran as `not_run` when the host's `isLedgered` tells an absent `readCall` from `false`: it asked the policy without `readCall`, which the dispatch passes. Both now ask the same. `isLedgered` must be pure.
- An interrupted review whose plan or selection could not be read listed only the calls the ledger recorded, none without a ledger or when the policy leaves the tool out. When the plan cannot be read it now lists the selected calls, with `toolName` `unknown tool` unless the ledger names it; when the selection cannot, every call of the plan. A call it knows nothing about is `unknown`. Keys are always staged keys, where some were ledger ids.
