# Controlled interruption and restart

Use [preload.mjs](preload.mjs) only in the selected fixture process. Bind the crash to a durable record. For example, distinguish a missing removal receipt from a completed removal. A signal alone cannot identify the interrupted step.

Run the [recovery cases](../../component/recovery/AGENTS.md) with the same private store across restarts. Check admitted responses and exact competing custody refusals with [restart helpers](restart.ts). Bound waits, release review gates, stop and join every contender, then remove the fixture root.
