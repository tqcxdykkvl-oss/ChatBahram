---
name: Account field character rules
description: User-specified accepted characters and length counting for account names and codes.
---

Account names and account codes must each contain 1–20 counted characters. Spaces are permitted but do not count. Arabic and English letters, Arabic-Indic and English digits, tatweel (ـ), hyphen (-), dagger (†), and Arabic question mark (؟) are allowed. Diacritics and other characters are not allowed.

For inline validation, show the exact text «خطا عاود ثانيا» without hamza. Do not show a top-of-screen toast for incorrect username/password credentials.

**Why:** the user explicitly defined these account-field rules for this chat app.

**How to apply:** Keep client validation, registration/login endpoints, and account-change handlers consistent; count Unicode characters rather than UTF-16 code units, never count ordinary spaces toward the limit, and preserve the requested inline error copy.
