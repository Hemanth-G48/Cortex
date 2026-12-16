---
title: Password hashing
tags: [security]
---
# Password hashing

Passwords should be stored with a slow, salted hash such as bcrypt or Argon2, never with a plain fast digest.

A unique salt per user defeats precomputed rainbow tables.
