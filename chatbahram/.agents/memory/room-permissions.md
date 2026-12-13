---
name: Room permissions
description: Durable rule for room-scoped chat roles and presence.
---

Admin privileges belong to the room, not to the account globally. The owner remains the owner in every room, while all other elevated roles must be stored and checked with the room identifier.

**Why:** A global role lets an admin unintentionally carry permissions into another room, which breaks room isolation.

**How to apply:** When adding room actions, check the socket's current room and resolve the role for that room before allowing moderation, promotion, games, or room-wide message actions.