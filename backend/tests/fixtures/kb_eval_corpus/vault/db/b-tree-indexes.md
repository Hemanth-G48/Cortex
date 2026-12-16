---
title: B-tree indexes
tags: [db, performance]
---
# B-tree indexes

A B-tree index lets the database locate a row by key in logarithmic time instead of scanning the table.

Every write must also update the index, so over-indexing slows inserts. Composite indexes follow the leftmost-prefix rule.
