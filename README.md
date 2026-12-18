# Fastest Nested JSON Flattener to Dotted CSV

![make.fun bounty](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce.svg)
![rank](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/karmilanerila/json-dotted-csv-flattener-v6/rank.svg)
![reward](https://make.fun/badge/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce/karmilanerila/json-dotted-csv-flattener-v6/reward.svg)

Entry for the make.fun bounty
["Fastest Nested JSON Flattener to Dotted CSV"](https://make.fun/bounty/u-bryanphan-fastest-nested-json-flattener-to-dotted-edb791ce).

`main.ts` (plain JavaScript, run as `node main.ts` on Node 22) reads the one
JSON file in `/input` — an array of objects — and writes the flattened CSV
table to `/output`: nested plain objects flatten to dotted column names,
arrays stay compact JSON strings, null/missing fields are empty cells,
columns are sorted lexicographically (JavaScript default string order), row
order is preserved, and fields containing a comma, quote, LF or CR are
quoted RFC 4180 style with LF line ends.

Design: a single-pass indexOf-based scanner over the input text (no
whole-document JSON.parse; only escape-bearing string tokens are decoded),
trie-interned column paths so each dotted name is built once, sparse row
storage, and direct Buffer emit with comma-run fills for sparse rows and a
reused dense row for dense ones.

License: MIT (see LICENSE).
