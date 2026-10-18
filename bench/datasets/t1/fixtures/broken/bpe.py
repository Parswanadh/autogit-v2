"""Intentionally broken BPE (tie-break wrong: picks lex largest pair)."""

from collections import defaultdict


def _symbols(word):
    return list(word) + ["</w>"]


def learn_bpe(word_counts, num_merges):
    words = {w: _symbols(w) for w in word_counts}
    merges = []
    for _ in range(num_merges):
        pair_counts = defaultdict(int)
        for word, freq in word_counts.items():
            syms = words[word]
            for i in range(len(syms) - 1):
                pair_counts[(syms[i], syms[i + 1])] += freq
        if not pair_counts:
            break
        best_count = max(pair_counts.values())
        candidates = [p for p, c in pair_counts.items() if c == best_count]
        best_pair = max(candidates)  # BUG: largest instead of smallest
        merges.append(best_pair)
        a, b = best_pair
        for word in words:
            syms = words[word]
            out = []
            i = 0
            n = len(syms)
            while i < n:
                if i < n - 1 and syms[i] == a and syms[i + 1] == b:
                    out.append(a + b)
                    i += 2
                else:
                    out.append(syms[i])
                    i += 1
            words[word] = out
    return merges


def apply_bpe(word, merges):
    syms = _symbols(word)
    for a, b in merges:
        out = []
        i = 0
        n = len(syms)
        while i < n:
            if i < n - 1 and syms[i] == a and syms[i + 1] == b:
                out.append(a + b)
                i += 2
            else:
                out.append(syms[i])
                i += 1
        syms = out
    return syms
