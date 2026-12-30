# Delivery entry points

Follow the [interface rules](../AGENTS.md). Extend [deliver](delivery.ts) when a checkpoint needs a new manual or foreground step. Keep eligibility in the domain and bind the operation through [composition](../../infrastructure/config/composition.ts).

For example, use the same next checkpoint for a manual check and an automatic check. Stop after one manual operation. Never turn a ready checkpoint into automatic human acceptance. A [subscriber](delivery-subscriber.ts) returns local work for the leased event. It cannot acknowledge its own effects.
