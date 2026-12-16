---
title: Cross-validation
tags: [ml, evaluation]
---
# Cross-validation

K-fold cross-validation divides the data into k folds and averages the validation score over all of them.

Each fold is held out once. Stratified folds keep the class balance; a nested loop is needed when tuning hyperparameters.
