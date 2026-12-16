"""Builds ``queries_v1.json``: 160 labelled queries (20 per category) over ``vault/``.

Labels were written by the author of the corpus (one annotator, no agreement
measure). A relevance label is a ``(path_rel, grade)`` pair; grade 2 or 3 counts
as relevant for binary metrics. Each note that has a key sentence is labelled by
document, and the harness checks the key sentence against the file at run time.

Near-duplicate notes (same key sentence) are added to every query that targets
their original, with the same grade, so a system is not penalised for returning
either copy.

Run:  python build_queries.py
"""

from __future__ import annotations

import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

DUPLICATES = {
    "ml/gradient-descent.md": ["ml/gradient-descent-copy.md"],
    "sec/tls.md": ["sec/tls-lecture.md"],
    "ai/rag.md": ["ai/rag-draft.md"],
}

G, OVF, REG = "ml/gradient-descent.md", "ml/overfitting.md", "ml/regularisation.md"
DT, CV = "ml/decision-trees.md", "ml/cross-validation.md"
TOK, EMB, STEM = "nlp/tokenization.md", "nlp/word-embeddings.md", "nlp/stemming.md"
NORM, BT, TX = "db/normalization.md", "db/b-tree-indexes.md", "db/transactions.md"
VM, RR, DL = "os/virtual-memory.md", "os/round-robin.md", "os/deadlock.md"
DJ, BS, DP = "algo/dijkstra.md", "algo/binary-search.md", "algo/dynamic-programming.md"
BAY, CI = "stats/bayes-theorem.md", "stats/confidence-intervals.md"
TCP, DNS = "net/tcp-handshake.md", "net/dns.md"
PWD, TLS = "sec/password-hashing.md", "sec/tls.md"
SR, POM = "study/spaced-repetition.md", "study/pomodoro.md"
RAG, CHK = "ai/rag.md", "ai/chunking.md"
REB, BIG, UT = "eng/git-rebase.md", "eng/big-o.md", "eng/unit-testing.md"

# (query, [primary doc]) for single-document categories; grade 3 is applied.
FACTUAL = [
    ("What does gradient descent update during training?", [G]),
    ("When does overfitting happen in a model?", [OVF]),
    ("How does a decision tree choose a split?", [DT]),
    ("What is k-fold cross-validation?", [CV]),
    ("What does L2 regularisation add to the loss?", [REG]),
    ("What does tokenization do to raw text?", [TOK]),
    ("What are word embeddings?", [EMB]),
    ("What does stemming do to words?", [STEM]),
    ("What is database normalization for?", [NORM]),
    ("How does a B-tree index find a row?", [BT]),
    ("What guarantees do ACID transactions give?", [TX]),
    ("What does virtual memory map?", [VM]),
    ("How does round-robin scheduling work?", [RR]),
    ("What four conditions cause a deadlock?", [DL]),
    ("What does Dijkstra's algorithm compute?", [DJ]),
    ("How many steps does binary search need?", [BS]),
    ("What is dynamic programming?", [DP]),
    ("What does Bayes theorem update?", [BAY]),
    ("What does a 95 percent confidence interval mean?", [CI]),
    ("How does the TCP three-way handshake work?", [TCP]),
]

PARAPHRASE = [
    ("In which direction are the model parameters adjusted to lower the loss during training?", [G]),
    ("Why does a model that studies noise in its training examples perform badly on new data?", [OVF]),
    ("How are the branches of a classification tree chosen so they separate classes best?", [DT]),
    ("How can you estimate a model's performance by rotating which slice of data is held out?", [CV]),
    ("How do you penalise large coefficients to keep a model simpler?", [REG]),
    ("How is running text cut into pieces before a language model reads it?", [TOK]),
    ("How can each word become a list of numbers that captures its meaning?", [EMB]),
    ("Why do the words running and runs get treated as the same root?", [STEM]),
    ("How should a schema be split so that no data is stored twice?", [NORM]),
    ("What structure lets a database jump straight to a key without reading every row?", [BT]),
    ("Which properties keep a group of database writes all-or-nothing and durable?", [TX]),
    ("How does an operating system give each program its own private address view?", [VM]),
    ("How does an OS share the processor fairly using fixed slices of time?", [RR]),
    ("Which four requirements must hold together for processes to get permanently stuck?", [DL]),
    ("How do you find the cheapest route from a start node when no road has negative cost?", [DJ]),
    ("How quickly can you find a value in a sorted list by repeatedly halving the search range?", [BS]),
    ("How can recomputing the same subproblems be avoided by storing their results?", [DP]),
    ("How should a prior belief change after seeing new evidence?", [BAY]),
    ("What does it mean that a 95 percent interval captures the mean in repeated sampling?", [CI]),
    ("Which three packets start a TCP connection?", [TCP]),
]

ABBREVIATION_SYNONYM = [
    ("ML gradient descent step size", [G]),
    ("NLP tokenization", [TOK]),
    ("DNS name resolution", [DNS]),
    ("TLS certificate chain", [TLS]),
    ("OS page tables", [VM]),
    ("DBMS normalization", [NORM]),
    ("RAG grounded answers", [RAG]),
    ("SGD learning rate step", [G]),
    ("NN training gradient", [G]),
    ("TTL DNS cache", [DNS]),
    ("ACID guarantees", [TX]),
    ("balanced tree index lookup", [BT]),
    ("process lockup conditions", [DL]),
    ("shortest route Dijkstra", [DJ]),
    ("word vectors meaning", [EMB]),
    ("fit to unseen data overfit", [OVF]),
    ("splitting words into subword pieces", [TOK]),
    ("keeping a password hash safe", [PWD]),
    ("flashcard review scheduling", [SR]),
    ("window sizing for retrieval chunks", [CHK]),
]

NATURAL = [
    ("I keep reading that my training loss goes down but my test results get worse, what is the name for that problem?", [OVF]),
    ("So in simple terms, when I train a neural net, how does the update step actually use the slope of the loss?", [G]),
    ("My teacher asked why we should not store plain passwords, what is the recommended way to store them?", [PWD]),
    ("Can you explain why a database index makes lookups fast even when the table has millions of rows?", [BT]),
    ("Two programs each waited for the other's file and everything froze, what conditions cause that kind of stall?", [DL]),
    ("For my assignment, can you walk through how a tree model decides where to split the data first?", [DT]),
    ("Why does a question answering model sometimes invent facts, and how does fetching passages first help?", [RAG]),
    ("When people feed a long essay into an AI assistant, how do they cut it into pieces that fit the context window?", [CHK]),
    ("I want to understand in plain language why being 95 percent confident does not mean a 95 percent chance the average is inside my interval.", [CI]),
    ("What happens behind the scenes when my browser first connects to a website, with the messages exchanged?", [TCP]),
    ("Why does a lookup in a sorted list take logarithmic time instead of reading every entry one by one?", [BS]),
    ("When I revise flashcards, why do hard cards come back after a few days instead of tomorrow?", [SR]),
    ("How does my operating system let several programs each think they have all of memory to themselves?", [VM]),
    ("Can you describe the Pomodoro method and its break pattern for a long study session?", [POM]),
    ("Why does the team say we should rebase our feature branch before opening a pull request, and what does that do to history?", [REB]),
    ("I keep hearing that algorithms should be judged by how their running time scales, what is that measure called?", [BIG]),
    ("Could you explain step by step how a tool turns a website name into an address, with caching in between?", [DNS]),
    ("How does a dynamic programming table avoid redoing work when the same subproblem shows up many times?", [DP]),
    ("When a unit test passes on my laptop but fails randomly in CI, what property should a good unit test have?", [UT]),
    ("I want to split my tables so the same customer address is not repeated everywhere; what is the technique called?", [NORM]),
]

# (query, [(doc, grade), ...]) — two documents each; grade 2 or 3 is relevant.
MULTI_DOC = [
    ("How do overfitting and regularisation relate?", [(OVF, 3), (REG, 3)]),
    ("How do cross-validation and overfitting help detect each other?", [(CV, 3), (OVF, 2)]),
    ("Compare decision trees and gradient descent for learning from data.", [(DT, 3), (G, 2)]),
    ("Tokenization and word embeddings in a language pipeline.", [(TOK, 3), (EMB, 3)]),
    ("Relate normalization and B-tree indexes in database design.", [(NORM, 3), (BT, 2)]),
    ("Transactions and deadlock in concurrent database access.", [(TX, 3), (DL, 2)]),
    ("Virtual memory and round-robin scheduling in an operating system.", [(VM, 3), (RR, 3)]),
    ("Dijkstra and dynamic programming for shortest paths.", [(DJ, 3), (DP, 2)]),
    ("Bayes theorem and confidence intervals in statistics.", [(BAY, 3), (CI, 3)]),
    ("TCP handshake and DNS lookups when loading a page.", [(TCP, 3), (DNS, 3)]),
    ("TLS and password hashing for secure logins.", [(TLS, 3), (PWD, 3)]),
    ("Retrieval augmented generation and chunking.", [(RAG, 3), (CHK, 3)]),
    ("Spaced repetition and the Pomodoro technique for studying.", [(SR, 3), (POM, 2)]),
    ("Git rebase and unit testing in a development workflow.", [(REB, 3), (UT, 2)]),
    ("Big O notation and binary search running time.", [(BIG, 3), (BS, 3)]),
    ("Stemming and tokenization in search pipelines.", [(STEM, 3), (TOK, 2)]),
    ("Word embeddings and gradient descent training.", [(EMB, 3), (G, 2)]),
    ("Decision trees and overfitting on small datasets.", [(DT, 3), (OVF, 2)]),
    ("Deadlock conditions and round-robin scheduling.", [(DL, 3), (RR, 2)]),
    ("ACID transactions and B-tree indexes in a relational database.", [(TX, 3), (BT, 3)]),
]

AMBIGUOUS = [
    ("learning rate", [G]),
    ("split", [DT]),
    ("round robin", [RR]),
    ("index", [BT]),
    ("normal form", [NORM]),
    ("fold", [CV]),
    ("penalty weights", [REG]),
    ("memory pages", [VM]),
    ("heap", [DJ]),
    ("handshake", [TCP]),
    ("salt", [PWD]),
    ("ease factor", [SR]),
    ("embedding", [EMB]),
    ("overlap windows", [CHK]),
    ("rebase", [REB]),
    ("shortest path", [DJ]),
    ("confidence", [CI]),
    ("atomicity", [TX]),
    ("tokens", [TOK]),
    ("stems", [STEM]),
]

TYPO = [
    ("gradeint descent", [G]),
    ("overfitng", [OVF]),
    ("regularisaton penalty", [REG]),
    ("tokenisation", [TOK]),
    ("embeddngs", [EMB]),
    ("normalizaton", [NORM]),
    ("b-tre index", [BT]),
    ("transacton atomicity", [TX]),
    ("virtal memory", [VM]),
    ("deadlok conditions", [DL]),
    ("dijkstr shortest path", [DJ]),
    ("binry search", [BS]),
    ("dynmic programing", [DP]),
    ("bayse theorem", [BAY]),
    ("confidnce interval", [CI]),
    ("TCP hanshake", [TCP]),
    ("pasword hashing", [PWD]),
    ("spaced repitition", [SR]),
    ("retreival augmented generation", [RAG]),
    ("cross validaton", [CV]),
]

OFF_TOPIC = [
    "best pizza toppings in Naples",
    "how many moons does Jupiter have",
    "who won the football world cup in 2014",
    "recommended running shoes for flat feet",
    "how to tune a guitar to open G",
    "capital city of Australia",
    "symptoms of seasonal allergies",
    "best way to learn a new language quickly",
    "how do airplanes stay in the air",
    "recipe for chocolate chip cookies",
    "the plot of Hamlet",
    "which planet is closest to the sun",
    "how to file taxes as a freelancer",
    "how to paint a watercolour sky",
    "what is the weather like in Iceland in winter",
    "how to brew kombucha at home",
    "history of the Eiffel Tower",
    "best mattress for back pain",
    "how many calories in an avocado",
    "who composed the four seasons",
]

# kb_concepts rows seeded into the hermetic database (aliases resolved by query expansion).
CONCEPTS = [
    {"canonical": "stochastic gradient descent", "aliases": ["sgd"]},
    {"canonical": "retrieval augmented generation", "aliases": ["rag"]},
    {"canonical": "domain name system", "aliases": ["dns"]},
    {"canonical": "transport layer security", "aliases": ["tls"]},
    {"canonical": "time to live", "aliases": ["ttl"]},
]


def _rels(pairs: list[tuple[str, int]]) -> list[dict]:
    rels: list[dict] = []
    for path, grade in pairs:
        rels.append({"path_rel": path, "grade": grade})
        for dup in DUPLICATES.get(path, []):
            rels.append({"path_rel": dup, "grade": grade})
    return rels


def build(out_dir: Path = HERE) -> dict:
    queries: list[dict] = []

    def add(category: str, items: list) -> None:
        for n, (text, rel) in enumerate(items, start=1):
            pairs = rel if rel and isinstance(rel[0], tuple) else [(d, 3) for d in rel]
            queries.append({
                "id": f"{category}-{n:02d}",
                "category": category,
                "query": text,
                "expect_abstain": False,
                "relevant": _rels(pairs),
            })

    add("factual", FACTUAL)
    add("paraphrase", PARAPHRASE)
    add("abbreviation_synonym", ABBREVIATION_SYNONYM)
    add("natural_question", NATURAL)
    add("multi_doc", MULTI_DOC)
    add("ambiguous", AMBIGUOUS)
    add("typo", TYPO)
    for n, text in enumerate(OFF_TOPIC, start=1):
        queries.append({
            "id": f"off_topic-{n:02d}",
            "category": "off_topic",
            "query": text,
            "expect_abstain": True,
            "relevant": [],
        })

    counts: dict[str, int] = {}
    for q in queries:
        counts[q["category"]] = counts.get(q["category"], 0) + 1
    dataset = {
        "name": "kb_eval_corpus_synthetic",
        "version": "1",
        "basis": "Author-labelled (single annotator). Relevance is per document; a duplicate note inherits its original's grade.",
        "concepts": CONCEPTS,
        "category_counts": counts,
        "queries": queries,
    }
    (out_dir / "queries_v1.json").write_text(json.dumps(dataset, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return dataset


if __name__ == "__main__":
    ds = build()
    print(f"{len(ds['queries'])} queries; {ds['category_counts']}")
