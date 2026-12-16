"""Deterministic builder for the synthetic retrieval-evaluation corpus.

Writes ``vault/**/*.md`` and ``MANIFEST.json`` next to this file. Every note is
synthetic (written for this evaluation, not copied from anyone's notes), so the
corpus can be committed. Re-running the script must reproduce the committed
files byte for byte; the harness verifies the SHA-256 values in the manifest.

Each core note has one ``KEY`` sentence: the answer sentence that relevance
labels point at. Distractors share no key sentence with any core note.

Run:  python build_corpus.py
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

# path_rel -> (key sentence or None, markdown body). Core notes first.
NOTES: dict[str, tuple[str | None, str]] = {
    # ----- machine learning -------------------------------------------------
    "ml/gradient-descent.md": (
        "Gradient descent updates parameters by stepping against the gradient of the loss, scaled by a learning rate.",
        "---\ntitle: Gradient descent\ntags: [ml, optimisation]\n---\n# Gradient descent\n\n"
        "Gradient descent is the workhorse optimiser for training neural networks and linear models.\n\n"
        "Gradient descent updates parameters by stepping against the gradient of the loss, scaled by a learning rate.\n\n"
        "A learning rate that is too large makes the loss oscillate; one that is too small makes training slow. "
        "Stochastic variants estimate the gradient on a mini-batch. See [[overfitting]].\n",
    ),
    "ml/overfitting.md": (
        "Overfitting happens when a model memorises training noise instead of the underlying pattern.",
        "---\ntitle: Overfitting\ntags: [ml, generalisation]\n---\n# Overfitting\n\n"
        "Overfitting happens when a model memorises training noise instead of the underlying pattern.\n\n"
        "Symptoms: training error keeps falling while validation error rises. Remedies include more data, "
        "early stopping, and [[regularisation]].\n",
    ),
    "ml/decision-trees.md": (
        "A decision tree picks the split that most reduces node impurity, measured by Gini index or entropy.",
        "---\ntitle: Decision trees\ntags: [ml, classification]\n---\n# Decision trees\n\n"
        "A decision tree picks the split that most reduces node impurity, measured by Gini index or entropy.\n\n"
        "Trees are easy to read but unstable: small changes in the data can change the top split. Pruning limits depth.\n\n"
        "| Measure | Range | Notes |\n|---|---|---|\n| Gini | 0 to 0.5 | cheap to compute |\n| Entropy | 0 to 1 | information gain |\n",
    ),
    "ml/cross-validation.md": (
        "K-fold cross-validation divides the data into k folds and averages the validation score over all of them.",
        "---\ntitle: Cross-validation\ntags: [ml, evaluation]\n---\n# Cross-validation\n\n"
        "K-fold cross-validation divides the data into k folds and averages the validation score over all of them.\n\n"
        "Each fold is held out once. Stratified folds keep the class balance; a nested loop is needed when tuning hyperparameters.\n",
    ),
    "ml/regularisation.md": (
        "L2 regularisation adds a penalty proportional to the squared size of the weights to the loss.",
        "---\ntitle: Regularisation\ntags: [ml, generalisation]\n---\n# Regularisation\n\n"
        "L2 regularisation adds a penalty proportional to the squared size of the weights to the loss.\n\n"
        "L1 regularisation instead drives some weights exactly to zero, which gives sparse models. "
        "Both reduce the variance that causes [[overfitting]].\n",
    ),
    # ----- natural language -------------------------------------------------
    "nlp/tokenization.md": (
        "Tokenization breaks raw text into units such as words, subwords or characters before modelling.",
        "---\ntitle: Tokenization\ntags: [nlp]\n---\n# Tokenization\n\n"
        "Tokenization breaks raw text into units such as words, subwords or characters before modelling.\n\n"
        "Subword schemes such as byte-pair encoding keep the vocabulary small while handling rare words.\n",
    ),
    "nlp/word-embeddings.md": (
        "Word embeddings map each word to a dense vector so that words used in similar contexts lie close together.",
        "---\ntitle: Word embeddings\ntags: [nlp, representation]\n---\n# Word embeddings\n\n"
        "Word embeddings map each word to a dense vector so that words used in similar contexts lie close together.\n\n"
        "Cosine similarity between vectors is the usual closeness measure. Pretrained embeddings can be fine-tuned on a small corpus.\n",
    ),
    "nlp/stemming.md": (
        "Stemming strips word endings with crude rules, so that running and runs both reduce to run.",
        "---\ntitle: Stemming\ntags: [nlp, search]\n---\n# Stemming\n\n"
        "Stemming strips word endings with crude rules, so that running and runs both reduce to run.\n\n"
        "Stemmers are fast but sometimes merge unrelated words; lemmatisation uses a dictionary and is slower.\n",
    ),
    # ----- databases --------------------------------------------------------
    "db/normalization.md": (
        "Normalization removes redundant data by splitting tables until each non-key column depends only on the key.",
        "---\ntitle: Database normalization\ntags: [db, schema]\n---\n# Database normalization\n\n"
        "Normalization removes redundant data by splitting tables until each non-key column depends only on the key.\n\n"
        "Third normal form is the usual target for transactional schemas. Denormalise deliberately for read-heavy reports.\n",
    ),
    "db/b-tree-indexes.md": (
        "A B-tree index lets the database locate a row by key in logarithmic time instead of scanning the table.",
        "---\ntitle: B-tree indexes\ntags: [db, performance]\n---\n# B-tree indexes\n\n"
        "A B-tree index lets the database locate a row by key in logarithmic time instead of scanning the table.\n\n"
        "Every write must also update the index, so over-indexing slows inserts. Composite indexes follow the leftmost-prefix rule.\n",
    ),
    "db/transactions.md": (
        "ACID transactions guarantee atomicity, consistency, isolation and durability for a group of operations.",
        "---\ntitle: Transactions\ntags: [db, concurrency]\n---\n# Transactions\n\n"
        "ACID transactions guarantee atomicity, consistency, isolation and durability for a group of operations.\n\n"
        "Isolation levels trade anomalies such as dirty reads against throughput. Serializable is the strictest level.\n",
    ),
    # ----- operating systems ------------------------------------------------
    "os/virtual-memory.md": (
        "Virtual memory maps each process's address space onto physical frames through page tables.",
        "---\ntitle: Virtual memory\ntags: [os, memory]\n---\n# Virtual memory\n\n"
        "Virtual memory maps each process's address space onto physical frames through page tables.\n\n"
        "A page fault loads a missing page from disk. The translation lookaside buffer caches recent translations.\n",
    ),
    "os/round-robin.md": (
        "Round-robin scheduling gives every runnable process a fixed time slice before switching to the next.",
        "---\ntitle: Round-robin scheduling\ntags: [os, scheduling]\n---\n# Round-robin scheduling\n\n"
        "Round-robin scheduling gives every runnable process a fixed time slice before switching to the next.\n\n"
        "A short quantum improves responsiveness but adds context-switch overhead.\n",
    ),
    "os/deadlock.md": (
        "A deadlock needs four conditions at once: mutual exclusion, hold and wait, no preemption and circular wait.",
        "---\ntitle: Deadlock\ntags: [os, concurrency]\n---\n# Deadlock\n\n"
        "A deadlock needs four conditions at once: mutual exclusion, hold and wait, no preemption and circular wait.\n\n"
        "Breaking any one condition prevents deadlock. Ordering locks is a common way to break circular wait.\n",
    ),
    # ----- algorithms -------------------------------------------------------
    "algo/dijkstra.md": (
        "Dijkstra's algorithm finds shortest paths from one source in a graph whose edge weights are non-negative.",
        "---\ntitle: Dijkstra's algorithm\ntags: [algorithms, graphs]\n---\n# Dijkstra's algorithm\n\n"
        "Dijkstra's algorithm finds shortest paths from one source in a graph whose edge weights are non-negative.\n\n"
        "A priority queue keyed by tentative distance gives O((V + E) log V) with a binary heap. Negative edges need Bellman-Ford.\n",
    ),
    "algo/binary-search.md": (
        "Binary search halves the sorted range on every comparison, so it needs about log2 n steps.",
        "---\ntitle: Binary search\ntags: [algorithms]\n---\n# Binary search\n\n"
        "Binary search halves the sorted range on every comparison, so it needs about log2 n steps.\n\n"
        "Off-by-one errors in the bounds are the most common bug. The input must be sorted first.\n",
    ),
    "algo/dynamic-programming.md": (
        "Dynamic programming solves a problem by combining answers to overlapping subproblems and caching them.",
        "---\ntitle: Dynamic programming\ntags: [algorithms]\n---\n# Dynamic programming\n\n"
        "Dynamic programming solves a problem by combining answers to overlapping subproblems and caching them.\n\n"
        "Top-down memoisation and bottom-up tabulation give the same answer; choose whichever is easier to reason about.\n",
    ),
    # ----- statistics -------------------------------------------------------
    "stats/bayes-theorem.md": (
        "Bayes theorem updates the probability of a hypothesis from its prior and the likelihood of the new evidence.",
        "---\ntitle: Bayes theorem\ntags: [stats]\n---\n# Bayes theorem\n\n"
        "Bayes theorem updates the probability of a hypothesis from its prior and the likelihood of the new evidence.\n\n"
        "A medical test with high sensitivity can still give mostly false positives when the disease is rare.\n",
    ),
    "stats/confidence-intervals.md": (
        "A 95 percent confidence interval is built by a procedure that covers the true mean in 95 percent of repeated samples.",
        "---\ntitle: Confidence intervals\ntags: [stats]\n---\n# Confidence intervals\n\n"
        "A 95 percent confidence interval is built by a procedure that covers the true mean in 95 percent of repeated samples.\n\n"
        "It is not a 95 percent probability that the mean lies inside one particular interval.\n",
    ),
    # ----- networking -------------------------------------------------------
    "net/tcp-handshake.md": (
        "TCP opens a connection with a three-way handshake of SYN, SYN-ACK and ACK.",
        "---\ntitle: TCP handshake\ntags: [networking]\n---\n# TCP handshake\n\n"
        "TCP opens a connection with a three-way handshake of SYN, SYN-ACK and ACK.\n\n"
        "Closing uses a four-message exchange of FIN segments, and the side that closes first enters TIME_WAIT.\n",
    ),
    "net/dns.md": (
        "DNS resolves a domain name to an IP address by asking recursive resolvers that query authoritative servers.",
        "---\ntitle: DNS\ntags: [networking]\n---\n# DNS\n\n"
        "DNS resolves a domain name to an IP address by asking recursive resolvers that query authoritative servers.\n\n"
        "Answers are cached for the record's TTL, which is why changes can take hours to appear.\n",
    ),
    # ----- security ---------------------------------------------------------
    "sec/password-hashing.md": (
        "Passwords should be stored with a slow, salted hash such as bcrypt or Argon2, never with a plain fast digest.",
        "---\ntitle: Password hashing\ntags: [security]\n---\n# Password hashing\n\n"
        "Passwords should be stored with a slow, salted hash such as bcrypt or Argon2, never with a plain fast digest.\n\n"
        "A unique salt per user defeats precomputed rainbow tables.\n",
    ),
    "sec/tls.md": (
        "TLS encrypts a connection and authenticates the server through a certificate chain issued by a trusted authority.",
        "---\ntitle: TLS\ntags: [security, networking]\n---\n# TLS\n\n"
        "TLS encrypts a connection and authenticates the server through a certificate chain issued by a trusted authority.\n\n"
        "The handshake negotiates keys with Diffie-Hellman; modern versions drop legacy ciphers.\n",
    ),
    # ----- study methods ----------------------------------------------------
    "study/spaced-repetition.md": (
        "Spaced repetition schedules each review just before memory fades, with intervals that grow after every successful recall.",
        "---\ntitle: Spaced repetition\ntags: [study, memory]\n---\n# Spaced repetition\n\n"
        "Spaced repetition schedules each review just before memory fades, with intervals that grow after every successful recall.\n\n"
        "Flashcard apps implement this with an ease factor per card; a failed recall resets the interval.\n",
    ),
    "study/pomodoro.md": (
        "The Pomodoro technique alternates twenty-five minutes of focused work with short breaks.",
        "---\ntitle: Pomodoro technique\ntags: [study, productivity]\n---\n# Pomodoro technique\n\n"
        "The Pomodoro technique alternates twenty-five minutes of focused work with short breaks.\n\n"
        "After four work blocks, take a longer break of fifteen to thirty minutes.\n",
    ),
    # ----- AI systems -------------------------------------------------------
    "ai/rag.md": (
        "Retrieval augmented generation fetches relevant passages first and then asks the model to answer from those passages only.",
        "---\ntitle: Retrieval augmented generation\ntags: [ai, retrieval]\n---\n# Retrieval augmented generation\n\n"
        "Retrieval augmented generation fetches relevant passages first and then asks the model to answer from those passages only.\n\n"
        "Answers should cite the passages they used. Weak retrieval produces confident but ungrounded answers. See [[chunking]].\n",
    ),
    "ai/chunking.md": (
        "Chunking splits long documents into overlapping windows so each retrieved piece fits the model's context budget.",
        "---\ntitle: Chunking\ntags: [ai, retrieval]\n---\n# Chunking\n\n"
        "Chunking splits long documents into overlapping windows so each retrieved piece fits the model's context budget.\n\n"
        "Chunks that are too small lose context; chunks that are too large dilute the match.\n",
    ),
    # ----- engineering ------------------------------------------------------
    "eng/git-rebase.md": (
        "Git rebase replays your commits on top of another base, giving a linear history without merge commits.",
        "---\ntitle: Git rebase\ntags: [engineering, git]\n---\n# Git rebase\n\n"
        "Git rebase replays your commits on top of another base, giving a linear history without merge commits.\n\n"
        "Never rebase commits that others have already pushed to a shared branch.\n",
    ),
    "eng/big-o.md": (
        "Big O notation describes how running time grows with input size and ignores constant factors.",
        "---\ntitle: Big O notation\ntags: [engineering, algorithms]\n---\n# Big O notation\n\n"
        "Big O notation describes how running time grows with input size and ignores constant factors.\n\n"
        "An O(n log n) sort beats an O(n squared) sort for large inputs, even if the constants differ.\n",
    ),
    "eng/unit-testing.md": (
        "A unit test checks one behaviour of a small unit in isolation, and it should run fast and deterministically.",
        "---\ntitle: Unit testing\ntags: [engineering, testing]\n---\n# Unit testing\n\n"
        "A unit test checks one behaviour of a small unit in isolation, and it should run fast and deterministically.\n\n"
        "Mock only what is slow or external; mocking everything tests the mocks.\n",
    ),
    # ----- near-duplicates (same key sentence, different note) --------------
    "ml/gradient-descent-copy.md": (
        "Gradient descent updates parameters by stepping against the gradient of the loss, scaled by a learning rate.",
        "---\ntitle: Gradient descent (lecture copy)\ntags: [ml]\n---\n# Gradient descent (lecture copy)\n\n"
        "Gradient descent updates parameters by stepping against the gradient of the loss, scaled by a learning rate.\n\n"
        "Copied from the lecture handout; the wording of the rest of this note is kept close to the original.\n",
    ),
    "sec/tls-lecture.md": (
        "TLS encrypts a connection and authenticates the server through a certificate chain issued by a trusted authority.",
        "---\ntitle: TLS (lecture notes)\ntags: [security]\n---\n# TLS (lecture notes)\n\n"
        "TLS encrypts a connection and authenticates the server through a certificate chain issued by a trusted authority.\n\n"
        "The handshake negotiates keys with Diffie-Hellman; modern versions drop legacy ciphers.\n",
    ),
    "ai/rag-draft.md": (
        "Retrieval augmented generation fetches relevant passages first and then asks the model to answer from those passages only.",
        "---\ntitle: RAG draft\ntags: [ai]\n---\n# RAG draft\n\n"
        "Retrieval augmented generation fetches relevant passages first and then asks the model to answer from those passages only.\n\n"
        "Draft notes from a planning meeting; the details are still open.\n",
    ),
    # ----- distractors (no key sentence, no overlap with core answers) ------
    "cooking/pancakes.md": (None, "---\ntitle: Pancakes\n---\n# Pancakes\n\nMix flour, milk, two eggs and a pinch of salt. Rest the batter ten minutes, then fry in butter over medium heat.\n"),
    "cooking/dal-recipe.md": (None, "---\ntitle: Dal\n---\n# Yellow dal\n\nSimmer red lentils with turmeric and garlic. Finish with cumin seeds fried in ghee.\n"),
    "cooking/sourdough.md": (None, "---\ntitle: Sourdough\n---\n# Sourdough\n\nFeed the starter the night before. Bulk ferment the dough until it nearly doubles, then shape and proof in a banneton.\n"),
    "cooking/bread-normal-texture.md": (None, "---\ntitle: Bread texture\n---\n# Bread texture\n\nA normal crumb is open and even. Under-proofed loaves are dense; over-proofed loaves collapse.\n"),
    "travel/kyoto-itinerary.md": (None, "---\ntitle: Kyoto\n---\n# Kyoto, three days\n\nDay one covers Fushimi Inari in the early morning. Spend the afternoon in Gion and the evening along the river.\n"),
    "travel/packing-list.md": (None, "---\ntitle: Packing list\n---\n# Packing list\n\nPack two pairs of shoes, a rain shell, a universal adapter and a copy of your passport.\n"),
    "travel/lisbon-budget.md": (None, "---\ntitle: Lisbon budget\n---\n# Lisbon budget\n\nBudget about sixty euros a day for a mid-range hotel, meals and trams. Trams are cheaper with a rechargeable card.\n"),
    "fitness/strength-program.md": (None, "---\ntitle: Strength program\n---\n# Strength program\n\nThree full-body sessions a week: squats, presses, rows and deadlifts, three sets of five repetitions.\n"),
    "fitness/running-plan.md": (None, "---\ntitle: Running plan\n---\n# Running plan\n\nBuild weekly distance by no more than ten percent. Keep most runs at a conversational pace.\n"),
    "fitness/stretching.md": (None, "---\ntitle: Stretching\n---\n# Stretching\n\nHold static stretches for thirty seconds. Stretch after training or on a rest day, not cold.\n"),
    "fitness/interval-training.md": (None, "---\ntitle: Interval training\n---\n# Interval training\n\nAlternate one minute hard with two minutes easy. Eight rounds make a hard but manageable session.\n"),
    "garden/tomato-care.md": (None, "---\ntitle: Tomatoes\n---\n# Tomato care\n\nStake the plants early and water at the base. Pinch out side shoots on indeterminate varieties.\n"),
    "garden/composting-decomposition.md": (None, "---\ntitle: Composting\n---\n# Composting\n\nGreen material supplies nitrogen and brown material supplies carbon. Decomposition is faster when the pile stays damp and turned.\n"),
    "garden/irrigation.md": (None, "---\ntitle: Irrigation\n---\n# Irrigation\n\nDrip lines save water. Water deeply twice a week rather than lightly every day.\n"),
    "finance/monthly-budget.md": (None, "---\ntitle: Monthly budget\n---\n# Monthly budget\n\nList fixed costs first, then allocate what remains to savings, food and leisure. Review the sheet at the end of each month.\n"),
    "finance/emergency-fund.md": (None, "---\ntitle: Emergency fund\n---\n# Emergency fund\n\nKeep three to six months of essential spending in an easy-access account.\n"),
    "finance/credit-cards.md": (None, "---\ntitle: Credit cards\n---\n# Credit cards\n\nPay the full statement balance each month to avoid interest. Set up automatic minimum payments as a backstop.\n"),
    "finance/index-funds.md": (None, "---\ntitle: Index funds\n---\n# Index funds\n\nAn index fund holds every company in a market index at low cost. Fees compound against you over decades.\n"),
    "music/chord-progressions.md": (None, "---\ntitle: Chord progressions\n---\n# Chord progressions\n\nThe I V vi IV progression appears in countless pop songs. Practise moving between the chords without looking.\n"),
    "music/practice-routine.md": (None, "---\ntitle: Practice routine\n---\n# Practice routine\n\nWarm up with scales for ten minutes, then work on one difficult passage slowly before playing it through.\n"),
    "history/roman-roads.md": (None, "---\ntitle: Roman roads\n---\n# Roman roads\n\nRoman roads were built in layers of gravel and paving stone. Many still follow their original straight lines.\n"),
    "history/industrial-revolution.md": (None, "---\ntitle: Industrial revolution\n---\n# Industrial revolution\n\nMechanised spinning and steam power moved textile production from homes into factories across Britain.\n"),
    "history/silk-road.md": (None, "---\ntitle: Silk Road\n---\n# Silk Road\n\nThe trade routes linked China with the Mediterranean and carried silk, spices and ideas westward.\n"),
    "history/round-table-politics.md": (None, "---\ntitle: Round table\n---\n# Round table talks\n\nA round table seating plan was chosen to signal equal status. Negotiators rotated the chair each morning.\n"),
    "hobby/chess-openings.md": (None, "---\ntitle: Chess openings\n---\n# Chess openings\n\nThe Italian game develops the bishop early and fights for the centre. Learn the main line before the traps.\n"),
    "hobby/photography-exposure.md": (None, "---\ntitle: Exposure\n---\n# Exposure\n\nAperture, shutter speed and ISO together set the exposure. Raising ISO adds grain but lets you shoot in dim light.\n"),
    "home/cleaning-schedule.md": (None, "---\ntitle: Cleaning schedule\n---\n# Cleaning schedule\n\nMonday kitchen, Wednesday bathrooms, Friday floors. Ten minutes a day beats one long session on Sunday.\n"),
    "home/laundry-tips.md": (None, "---\ntitle: Laundry\n---\n# Laundry tips\n\nSort by colour and fabric weight. Wash cold to protect dark clothes, and air-dry wool flat.\n"),
    "pets/dog-training.md": (None, "---\ntitle: Dog training\n---\n# Dog training\n\nReward the behaviour within a second. Keep sessions to five minutes and end while the dog is still keen.\n"),
    "pets/aquarium-setup.md": (None, "---\ntitle: Aquarium\n---\n# Aquarium setup\n\nCycle the tank for four weeks before adding fish. Change a quarter of the water each week.\n"),
    "health/sleep-hygiene.md": (None, "---\ntitle: Sleep\n---\n# Sleep hygiene\n\nKeep a fixed wake time, dim the lights an hour before bed and keep the bedroom cool.\n"),
    "health/hydration.md": (None, "---\ntitle: Hydration\n---\n# Hydration\n\nDrink water with each meal and more in hot weather. Pale yellow urine is a simple check.\n"),
    "career/cv-tips.md": (None, "---\ntitle: CV tips\n---\n# CV tips\n\nLead with measurable results. Keep the layout to one page for early-career roles.\n"),
    "career/interview-prep-general.md": (None, "---\ntitle: Interview prep\n---\n# Interview prep\n\nPrepare three stories about past projects. Research the company and write two questions for the interviewer.\n"),
}


# W0-3: lifecycle, format and name fixtures. Archived and deleted notes are real
# vault files. The harness applies the state the production code sets
# (``archive_document``; the folder sweep after the file is removed).
NOTES.update({
    # Near-duplicates, not byte copies: an identical body is merged by the scanner's content hash.
    "ml/gradient-descent-archived-copy.md": (
        None,
        NOTES["ml/gradient-descent.md"][1].replace("# Gradient descent\n", "# Gradient descent (old export)\n", 1)
        + "\nExported from an older vault.\n",
    ),
    "ml/overfitting-archived-copy.md": (
        None,
        NOTES["ml/overfitting.md"][1].replace("# Overfitting\n", "# Overfitting (old export)\n", 1)
        + "\nExported from an older vault.\n",
    ),
    "study/old-flashcard-draft.md": (
        None,
        "---\ntitle: Old flashcard draft\n---\n# Old flashcard draft\n\n"
        "Draft cards for spaced repetition, superseded by the newer deck. Delete after review.\n",
    ),
    # UUID-shaped name, as an upload is stored (routers/kb_documents.py:195).
    "3f1c8a0e5b9d4e2f8a6c7d1e0b9a4c53.md": (
        None,
        "---\ntitle: Uploaded slides\n---\n# Uploaded slides\n\n"
        "Lecture slides uploaded from a phone scan, kept under a generated name.\n",
    ),
})
LIFECYCLE: dict[str, str] = {
    "ml/gradient-descent-archived-copy.md": "archived",
    "ml/overfitting-archived-copy.md": "archived",
    "study/old-flashcard-draft.md": "deleted",
}
# Short multi-page PDFs (no key sentences: they test extraction and ranking, not labels).
PDFS: dict[str, list[str]] = {
    "study/lab-safety-pdf.pdf": [
        "Lab safety page one: wear goggles at all times in the workshop.",
        "Lab safety page two: label every reagent bottle with its date.",
        "Lab safety page three: report any spill to the supervisor at once.",
    ],
    "history/guild-charter-pdf.pdf": [
        "Guild charter page one: members elect a master every two years.",
        "Guild charter page two: apprentices must complete a masterpiece.",
        "Guild charter page three: dues are paid at the spring meeting.",
    ],
    "garden/seed-catalogue-pdf.pdf": [
        "Seed catalogue page one: sow beans after the last frost.",
        "Seed catalogue page two: thin lettuce seedlings to ten centimetres.",
        "Seed catalogue page three: save seed only from open pollinated plants.",
    ],
}


def _pdf_bytes(pages: list[str]) -> bytes:
    """Minimal, deterministic PDF with one Helvetica text line per page."""
    n = len(pages)
    kids = " ".join(f"{4 + 2 * i} 0 R" for i in range(n))
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Kids [{kids}] /Count {n} >>".encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for i, text in enumerate(pages):
        assert all(c not in text for c in "()\\") and text.isascii(), text
        stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("ascii")
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {5 + 2 * i} 0 R >>".encode()
        )
        objects.append(f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream")
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for num, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{num} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_at}\n%%EOF\n".encode()
    return bytes(out)


def build(out_dir: Path = HERE) -> dict:
    vault = out_dir / "vault"
    files = []
    for path_rel, (key, body) in sorted(NOTES.items()):
        if key is not None:
            assert body.count(key) == 1, f"key sentence must appear exactly once in {path_rel}"
        target = vault / path_rel
        target.parent.mkdir(parents=True, exist_ok=True)
        data = body.encode("utf-8")
        target.write_bytes(data)
        files.append({
            "path_rel": path_rel,
            "sha256": hashlib.sha256(data).hexdigest(),
            "bytes": len(data),
            "key_passage": key,
            "doc_type": "md",
            "status": LIFECYCLE.get(path_rel, "active"),
        })
    for path_rel, pages in sorted(PDFS.items()):
        target = vault / path_rel
        target.parent.mkdir(parents=True, exist_ok=True)
        data = _pdf_bytes(pages)
        target.write_bytes(data)
        files.append({
            "path_rel": path_rel,
            "sha256": hashlib.sha256(data).hexdigest(),
            "bytes": len(data),
            "key_passage": None,
            "doc_type": "pdf",
            "pages": len(pages),
            "status": LIFECYCLE.get(path_rel, "active"),
        })
    files.sort(key=lambda f: f["path_rel"])
    manifest = {
        "name": "kb_eval_corpus_synthetic",
        "version": "1",
        "note": "Synthetic notes written for the retrieval evaluation. No private content.",
        "files": files,
    }
    (out_dir / "MANIFEST.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


if __name__ == "__main__":
    m = build()
    print(f"wrote {len(m['files'])} notes; core={sum(1 for f in m['files'] if f['key_passage'])}")
