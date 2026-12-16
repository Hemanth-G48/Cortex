---
title: Dijkstra's algorithm
tags: [algorithms, graphs]
---
# Dijkstra's algorithm

Dijkstra's algorithm finds shortest paths from one source in a graph whose edge weights are non-negative.

A priority queue keyed by tentative distance gives O((V + E) log V) with a binary heap. Negative edges need Bellman-Ford.
