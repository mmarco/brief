# Embedding model settings Specification

## Purpose
Let users explicitly acquire and select an on-device embedding model, with truthful readiness, recoverable downloads and safe transitions between incompatible vector spaces.

## Requirements

### Requirement: Default and optional model selection
Brief SHALL enable the verified Nomic Embed Text v1.5 companion for automatic visual indexing. Preserve explicit disablement, the retired Qwen notice and working text search during acquisition.

#### Scenario: First launch
- **WHEN** a fresh profile opens Settings
- **THEN** Brief prepares Nomic automatically for eligible files and keeps keyword search available

#### Scenario: Upgrade with Nomic active
- **WHEN** a profile that had Nomic enabled and active opens after this change
- **THEN** Nomic stays enabled, no download starts, and chunks of the new index are embedded as they are written

#### Scenario: Upgrade with Qwen active
- **WHEN** a profile that had Qwen3-Embedding 8B active opens after this change
- **THEN** semantic search is disabled, Settings shows Nomic with a notice that Qwen is no longer supported and an explicit Download and use action, and Search returns lexical results

#### Scenario: Model unavailable
- **WHEN** Nomic is missing, fails verification, or neither the user's runtime nor Brief's own runtime is running
- **THEN** Settings explains the unavailable state and offers Retry, and Search keeps returning lexical results with the keyword-only notice

#### Scenario: First launch and upgrade
- **WHEN** a fresh profile or an upgraded profile without a saved model selection opens Settings
- **THEN** Brief prepares Nomic automatically for eligible files and keeps keyword search available

#### Scenario: Saved Qwen selection
- **WHEN** an upgraded profile has Qwen3-Embedding 8B selected but not active
- **THEN** the selection reads as Nomic, nothing is downloaded, and Settings notes that Qwen is no longer supported

#### Scenario: Selected model unavailable
- **WHEN** Nomic is missing, incompatible, out of memory or offline
- **THEN** Settings explains the unavailable state and offers Retry, lexical search stays usable, and no other model is acquired or activated

### Requirement: Explicit model acquisition and truthful progress
A user SHALL be able to download and use Nomic explicitly, or use an already installed and verified copy. Before downloading, Settings SHALL name the model and its approximate download size, and explain that inference runs locally. Download, verification and embedding progress SHALL be distinct states, with progress, Cancel and Retry where applicable. Embedding progress SHALL be shown as embedded chunks out of indexed chunks. A missing local runtime or filesystem permission denial SHALL produce an actionable error without requesting unrelated macOS permissions.

#### Scenario: Download and use
- **WHEN** the user invokes Download and use for Nomic
- **THEN** only Nomic is acquired and verified, the engine is enabled, and existing chunks are embedded in the background with visible progress

#### Scenario: Download failure or interrupted launch
- **WHEN** download fails, is cancelled, or the app restarts before verification completes
- **THEN** the engine stays disabled, incomplete acquisition is not reported as ready, Search remains lexical, and further network acquisition requires explicit Retry

#### Scenario: Shared model cache
- **WHEN** acquisition is cancelled or the embedding feature is disabled
- **THEN** Brief fences activation and stops its own pending work without deleting shared runtime models or promising removal of partial files owned by that runtime

#### Scenario: Select optional Qwen
- **WHEN** a user looks for Qwen3-Embedding 8B in Settings
- **THEN** it is not offered, and no request for it is sent to Ollama or any download host

### Requirement: Safe activation and model switching
Activation SHALL require the pinned artifact identity and 768-dimension output. Disabling the engine SHALL stop embedding and semantic search immediately and keep stored vectors. Re-enabling the same verified model SHALL reuse them. A changed artifact identity SHALL discard stored vectors before new ones contribute, without clearing chunks, lexical search, source records, checkpoints, connection state, files or saved chats. Activation SHALL NOT require an application restart.

#### Scenario: Disable and restart
- **WHEN** the user disables the embedding engine and restarts the app
- **THEN** embedding work and semantic retrieval remain disabled, Search is lexical, and no automatic model download occurs

#### Scenario: Re-enable
- **WHEN** the user enables Nomic again with the same verified artifact
- **THEN** previously stored vectors are used at once and only chunks written while disabled are embedded

#### Scenario: Artifact changed
- **WHEN** the installed Nomic artifact no longer matches the pinned identity
- **THEN** activation is refused with an explanation, lexical search continues, and no vector from the other artifact is served

#### Scenario: Switch while work is in flight
- **WHEN** the user disables Nomic while chunks are being embedded or a query is being embedded
- **THEN** late vectors from that work are not stored or served, lexical search remains available, and embedding resumes durably when Nomic is enabled again

#### Scenario: Rapid selections and stale events
- **WHEN** an earlier download finishes after the user cancelled it or disabled the engine
- **THEN** that completion cannot enable the engine or overwrite the newer Settings state

### Requirement: Local-only inference and separate download traffic
Embedding of personal, work and ambiguous records, source cards and queries SHALL remain on-device regardless of configured cloud keys, answer-model settings or whether Ask is enabled. Remote endpoints and redirects SHALL be rejected for inference. Download requests SHALL contain only public model acquisition information, not private records or queries. The feature MUST NOT install anything outside Brief's own app and data folders, and MUST NOT reuse an incompatible legacy embedding model. The runtime Brief bundles SHALL listen only on a loopback address.

#### Scenario: All privacy contexts
- **WHEN** personal, work and ambiguous records are indexed or searched with Nomic
- **THEN** all use the same on-device-only policy and no private inputs are sent to a cloud model or download host

#### Scenario: Artifact identity changes
- **WHEN** the installed Nomic's identity no longer matches the pinned recipe
- **THEN** semantic work becomes unavailable, vectors from the other artifact cannot be stored or served, and lexical search remains usable until the identity is explicitly resolved

#### Scenario: Brief's runtime stays local
- **WHEN** Brief's own runtime is running
- **THEN** it accepts connections only on a loopback address, and nothing outside Brief's app and data folders was installed to provide it

### Requirement: Brief provides the embedding runtime
Search embeddings SHALL work on macOS and Windows ARM64 with no separately installed model runtime. When a compatible local runtime already answers at its standard loopback address, Brief SHALL use it as today. Otherwise Brief SHALL start its own bundled runtime on a separate loopback port when embedding work, a query embedding or an explicit download needs it, and SHALL stop it when Brief quits. Brief's runtime SHALL use the same pinned Nomic recipe and artifact identity, and SHALL keep its models in Brief's own data folder. Brief SHALL NOT stop, restart or reconfigure a runtime it did not start. When Brief's runtime cannot start, Settings SHALL say so with Retry, and Search SHALL stay lexical.

#### Scenario: New Mac without Ollama
- **WHEN** the user chooses Download and use for Nomic on a Mac where no Ollama is installed
- **THEN** Brief starts its own runtime, downloads and verifies Nomic, enables the engine and embeds existing chunks, with no separate install

#### Scenario: Owner's Mac with Ollama running
- **WHEN** the user's own Ollama already serves the verified Nomic model
- **THEN** Brief uses it, starts no runtime of its own, and stored vectors stay valid

#### Scenario: Runtime fails to start
- **WHEN** Brief's own runtime exits at startup
- **THEN** Settings shows the embedding engine unavailable with Retry, no other model is tried, and Search returns lexical results

#### Scenario: Windows ARM64 without Ollama
- **WHEN** a development or installed build needs local embeddings on Windows ARM64 without a running user server
- **THEN** Brief uses its verified private executable and profile model store without installing a system service or changing the Ask vendor

### Requirement: Local visual embeddings
Brief SHALL acquire and verify Nomic Embed Vision v1.5 automatically for eligible files. Respect cancellation and explicit disablement. Use compatible local text and visual encoders. A visual model change MUST invalidate only the affected visual vectors.

#### Scenario: Visual model unavailable
- **WHEN** the visual runtime or weights fail verification
- **THEN** Brief explains how to retry and keeps keyword search and compatible text search available

#### Scenario: Engine disabled
- **WHEN** the user disables local embeddings during a batch
- **THEN** Brief stops semantic work, rejects late vectors and preserves searchable text

#### Scenario: Visual search
- **WHEN** a user searches for a visible object with both encoders active
- **THEN** Brief compares the local text query with compatible local visual vectors without transmitting it for visual inference

### Requirement: Local models in the Search overview
Search SHALL group Nomic Text and Vision under On this device. It SHALL show each current state and disclose routine setup actions on demand. The view SHALL keep keyword fallback, upgrade notices and recovery steps discoverable.

#### Scenario: Models ready
- **WHEN** the local models are ready
- **THEN** Search shows their names, status and available embedding progress
- **AND** routine download instructions remain collapsed

#### Scenario: Model needs attention
- **WHEN** a model is missing, unavailable, downloading, disabled or unverified
- **THEN** the affected row shows its actual state and applicable action
- **AND** download size and local execution are clear before acquisition
- **AND** installed Vision without semantic search does not appear ready for visual retrieval
