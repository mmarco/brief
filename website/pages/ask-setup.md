# Configure and troubleshoot Ask

Open **Settings → Search and Assistant → AI provider** and select the provider that should answer your questions. Group suggestions use the same provider. [Priority matching](./technical/priorities) has separate Reranker and Classifier controls. Check the selected route before sending sensitive source material. Brief uses the Ask provider for your question and the supporting records its tools return. A missing credential stops the request.

| Provider | What to configure | What receives the request |
| --- | --- | --- |
| Claude | Save the Anthropic key for this provider in Settings. | Anthropic. |
| OpenRouter | Save an OpenRouter key and choose an available model. | The OpenRouter gateway and the provider serving the selected route. |
| LLM API | Save an LLM API key and choose the model in Settings. | llmapi.ai and its upstream provider. |
| OpenAI | Save an OpenAI key and choose the model in Settings. | OpenAI. |
| Local Bonsai | Use the compatible local Prism llama-server and Bonsai model. The managed download and runtime are available on supported macOS setups. | The local server. Windows ARM64 live-model support remains in validation. |

Start with a question whose answer you can check against one held record. Inspect its citation and **Tool activity**. For example, after the [connector fixture walkthrough](./connector-fixture), ask which animal appears in the Launch Plan note. Opening the cited record lets you compare the answer with the source.

## Diagnose the failing step

| Symptom | Check |
| --- | --- |
| The composer reports a missing or refused key | Check the selected cloud provider and save a valid key for that provider in Settings. A key saved for another service does not configure it. |
| A gateway model is missing or a call is refused | Check the selected route in Settings and the message for that provider. Model-list availability and permission to send a question are separate. |
| Local Ask is loading or unavailable | Check the model download and server status. Bonsai requires the compatible Prism runtime. A compatible user-run server at loopback port 8080 can serve Ask. |
| Ask runs but finds no evidence | Check the account mode, import status and text coverage. Inspect the tool result and search for a known word. A functioning model can receive an empty result set. |
| Keyword search works but meaning search is unavailable | Check the separate embedding setting. Nomic embeddings use local Ollama. They can be unavailable while Ask works, and keyword search can work while both models are unavailable. |

Changing the Ask provider leaves [priority matching](./technical/priorities) routes intact. Matching can classify through a decision model on LLM API, OpenRouter or OpenAI, or a supported structured chat model on OpenRouter or direct Anthropic. For what leaves the device, see [privacy and provider actions](./privacy). For follow-ups, citations and saved versions, see [Ask conversations and evidence](./ask-evidence). The backend contract is `openspec/specs/ask-backends/spec.md`.
