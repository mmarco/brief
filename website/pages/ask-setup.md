# Configure and troubleshoot Ask

Open **Settings → Search and Assistant → AI provider** and select the AI vendor in the **AI vendor** row. Ask, [priority matching](./technical/priorities), Inbox row summaries and group suggestions all use this vendor. The page then shows only the options that vendor supports. Check the selected vendor before sending sensitive source material. Brief uses the vendor for your question and the supporting records its tools return. A missing key stops the request. Brief never sends it to another vendor.

| Vendor | What to configure | What receives the request |
| --- | --- | --- |
| OpenRouter (default) | Save an OpenRouter key and choose an available model. | The OpenRouter gateway and the company serving the selected model. |
| Claude | Save the Anthropic key in Settings. | Anthropic. |
| OpenAI | Save an OpenAI key and choose the model in Settings. | OpenAI. |
| Ollama · this Mac | Install and start [Ollama](https://ollama.com/download) 0.8.0 or later, then pull a model that can use tools. Brief does not install, start or update Ollama or its models. | Your own Ollama at `127.0.0.1:11434`. Nothing leaves the device. |
| LLM API | Save an LLM API key and choose the model in Settings. | llmapi.ai and its upstream provider. |

Start with a question whose answer you can check against one held record. Inspect its citation and **Tool activity**. For example, after the [connector fixture walkthrough](./connector-fixture), ask which animal appears in the Launch Plan note. Opening the cited record lets you compare the answer with the source.

## Diagnose the failing step

| Symptom | Check |
| --- | --- |
| The composer reports a missing or refused key | Check the selected vendor and save a valid key for that vendor in Settings. A key saved for another vendor does not configure it. |
| A gateway model is missing or a call is refused | Check the selected model in Settings and the message for that vendor. Model-list availability and permission to send a question are separate. |
| Settings says "Not running on this Mac" | Start Ollama, or select **Open Ollama**, then select **Check again**. If Ollama is not installed, select **Get Ollama**. An old Ollama shows that it needs an update. |
| Ollama runs but no model is listed | Pull a model that can use tools for Ask, or one that can return structured answers for matching, then select **Check again**. |
| Ask runs but finds no evidence | Check the account mode, import status and text coverage. Inspect the tool result and search for a known word. A functioning model can receive an empty result set. |
| Keyword search works but meaning search is unavailable | Check the separate embedding setting. Nomic embeddings use local Ollama. They can be unavailable while Ask works, and keyword search can work while both models are unavailable. |

Changing the vendor also moves [priority matching](./technical/priorities) to that vendor. **Allow background matching** stays as it was. Only OpenRouter adds a **Shortlist model**. For what leaves the device, see [privacy and provider actions](./privacy). For follow-ups, citations and saved versions, see [Ask conversations and evidence](./ask-evidence). The backend contract is `openspec/specs/ask-backends/spec.md`.
