---
name: Database schema safety
description: How the chat's legacy points data should be handled during schema cleanup.
---

The legacy points column contains historical user data and should not be dropped automatically; the application must stop reading and writing points first, then remove the column only after explicit confirmation that the stored values can be discarded.

**Why:** The development database warned that removing the column would delete 11 existing values and refused the non-interactive push.

**How to apply:** Keep the column unused until the user confirms destructive cleanup; create unrelated new tables separately when needed.