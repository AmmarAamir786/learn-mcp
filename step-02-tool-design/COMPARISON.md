# A bad tool and a good tool

Both tools are meant to save a note about a customer. The bad one is `process` in `src/bad-tool.ts`, and it is never put online. The good one is `create_note` in `src/index.ts`.

| | Bad: `process` | Good: `create_note` |
| --- | --- | --- |
| **Name** | Could mean anything | Says what it does |
| **Description** | None | Says what it does and when to use it |
| **Input** | One optional piece of text | A customer, the text and a kind, each with limits |
| **Error** | "Failed" | Says which input is wrong |
| **Result** | "ok" | The saved note and its ID |

## An example

A sales rep says: "Note that I called Ali at Karachi Foods. He wants a price list on Friday."

- **With `process`:** nothing in the tool mentions notes or customers, so the model may not pick it. If it does, it has to guess what to put in `data`.
- **With `create_note`:** the words "note" and "customer" match the request. The inputs show the model what to send: customer `Karachi Foods`, kind `call`, and the text.

The model never sees the code inside a tool. It chooses using only the name, the description and the inputs.
