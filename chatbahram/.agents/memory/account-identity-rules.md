---
name: Account identity rules
description: Duplicate display names must stay isolated by stable account identity.
---

Account display names may be reused, including the name «بهرم». Each account is identified by its stable user ID; login with a repeated name must select only the account whose password matches. Never infer ownership or permissions from a display name.

**Why:** the user explicitly wants duplicate names while preventing access to another account without its password.

**How to apply:** Use account IDs for relationships, messages, bans, room roles, sessions, and authorization; keep names as display text only.
