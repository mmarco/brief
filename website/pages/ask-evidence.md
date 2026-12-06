# Continue an Ask conversation and inspect its evidence

Open **Assistant** beside Search to resume the current conversation while you read. Choose **History** to find a saved chat by its opening question, or **New chat** to start another. A follow-up continues the selected thread. Regenerating an answer creates another branch and preserves the earlier answer with its own tool results.

## Check what supported an answer

1. Find a numbered citation in the answer. Hover over it or focus it with the keyboard to inspect the saved excerpt. This preview uses the evidence associated with that answer.
2. Open the citation to see the **current held record** when it is available. For a message, Brief opens the selected message in conversation context. From the Assistant dock, the cited record opens in the main area and the dock stays open.
3. Choose **View saved copy** to inspect the version the model received. The copy identifies whether the tool supplied a search snippet or a whole record. If an amount, date or sentence has changed, compare this copy with the current record.
4. Close the reader or use Back to resume the chat. **Tool activity** shows which tools ran. Opening a citation, closing the reader or moving back does not send another question.

<DiagramFigure name="citation-versions" title="One citation, two reads" :height="300" />

## When a record changes or disappears

| What happened | What you can expect |
| --- | --- |
| A source record was edited and reimported | The current reader can show the newer version. The saved copy shows the exact representation used by the cited answer, including any limits on its coverage. |
| Brief has evidence that the original was deleted at its source | Brief can retain the last acquired version and label it **Deleted at source**. The saved citation remains inspectable while Brief holds its evidence. |
| You disconnect the source and choose **Keep** | Brief keeps the imported records and their saved evidence. Actions requiring a live connection can still be unavailable. |
| You delete the record from Brief, or delete the account’s imported data | Affected citations show **Deleted from Brief**. Their source content is removed from saved-copy reads and subsequent model replay. The existing generated answer can still contain text from the source. |
| Access to a Drive file is lost | Brief withholds the evidence from later model replay and tool reads. A previously saved reader can still show what the earlier answer used. |

A saved chat appearing in History does not give the model access to all the records that chat once referenced. New reads obey the [active account mode](./first-run) and the source’s current eligibility. See [the MCP tool guide](./technical/mcp) for the read capabilities and [privacy and provider actions](./privacy) for what a cloud backend can receive.

In the checkout, `openspec/specs/ask-chats/spec.md` describes conversation behavior and `openspec/specs/ask-source-snapshots/spec.md` defines saved evidence.
