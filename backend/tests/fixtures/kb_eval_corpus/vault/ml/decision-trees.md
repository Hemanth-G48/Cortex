---
title: Decision trees
tags: [ml, classification]
---
# Decision trees

A decision tree picks the split that most reduces node impurity, measured by Gini index or entropy.

Trees are easy to read but unstable: small changes in the data can change the top split. Pruning limits depth.

| Measure | Range | Notes |
|---|---|---|
| Gini | 0 to 0.5 | cheap to compute |
| Entropy | 0 to 1 | information gain |
