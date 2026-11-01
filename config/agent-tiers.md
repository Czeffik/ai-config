# Agent tiers

This file is the single configuration point for shared tier names, reviewer assignments, and provider-specific model mappings. The user defines the tiers and mappings; no model names or tier hierarchy are inferred from examples in conversation.

The default reviewer tier is `standard`. A dash in a role assignment means inherit the default; a dash in optional execution settings means no explicit override. A missing or unavailable mapping for the selected tier requires a selection decision rather than a silent fallback.

## Reviewer assignments

An explicit role assignment takes precedence over the default reviewer tier. Additional focused reviewer roles may be added when agreed.

| Setting | Tier |
| --- | --- |
| Default reviewer tier | `standard` |
| Requirements and business alignment | — |
| Architecture | — |
| Clean code | — |
| Testing | — |
| Engineering | — |

## Tier definitions

The user-defined tiers are `frontier`, `advanced`, `standard`, and `lightweight`. Their mappings are explicit choices, not a claim that models from different providers have equivalent capabilities. Both `advanced` and `standard` intentionally map to Claude Sonnet 5.5 for Anthropic; keep the tiers distinct for their different OpenAI mappings.

## Provider mappings

Use the row for the selected tier and available provider. These are direct provider model identifiers; confirm that the target environment exposes the requested model before selection. Optional execution settings may be added when explicitly chosen and supported.

| Tier | Provider | Model | Model identifier | Optional execution settings |
| --- | --- | --- | --- | --- |
| `frontier` | OpenAI | GPT-6 Astra | `gpt-6-astra` | — |
| `frontier` | Anthropic | Claude Opus 5.5 | `claude-opus-5-5` | — |
| `advanced` | OpenAI | GPT-6.1 Sol | `gpt-6.1-sol` | — |
| `advanced` | Anthropic | Claude Sonnet 5.5 | `claude-sonnet-5-5` | — |
| `standard` | OpenAI | GPT-6.1 Terra | `gpt-6.1-terra` | — |
| `standard` | Anthropic | Claude Sonnet 5.5 | `claude-sonnet-5-5` | — |
| `lightweight` | OpenAI | GPT-6 Luna | `gpt-6-luna` | — |
| `lightweight` | Anthropic | Claude Haiku 5.5 | `claude-haiku-5-5` | — |

Model identifiers verified on 2026-11-01 against the [OpenAI model catalog](https://developers.openai.com/api/docs/models) and [Anthropic model overview](https://platform.claude.com/docs/en/models/overview). These sources establish identifiers, not account-specific access or cross-provider selection support in a particular runtime.

This is declarative configuration for agents to consult. It does not install models, switch providers, or implement runtime routing. Review responsibilities and handling of selection limitations are defined in [review rules](../rules/review.md#reviewer-tiers).
