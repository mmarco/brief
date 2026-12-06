# slack-custom-emoji Specification

## Purpose
Keep a local copy of each connected Slack workspace's custom emoji, so that Brief can show a custom emoji as its image in that workspace's messages and reactions without a network request at reading time.

## Requirements

### Requirement: Brief keeps each workspace's custom emoji list
For each connected Slack workspace, Brief SHALL read the workspace's custom emoji list and SHALL keep, for each emoji, its name and either its image address or the name it is an alias of. The list SHALL belong to that workspace's account only: an emoji of one workspace SHALL never apply to a message of another workspace. Brief SHALL keep no other data from the list. When Slack reports a new image address for a name, Brief SHALL replace the saved image after the new image is saved, and SHALL keep showing the old image until then. A list that Brief cannot read SHALL change nothing that Brief already holds, SHALL NOT be reported as an import failure of the workspace, and SHALL be tried again at the next scheduled read.

#### Scenario: First read after sign-in
- **WHEN** the user connects a workspace that has 1,200 custom emoji, of which 40 are aliases
- **THEN** Brief holds 1,200 names for that account, 1,160 with an image to download and 40 with an alias target

#### Scenario: Two workspaces with the same emoji name
- **WHEN** two connected workspaces each define `:ship:` with a different image
- **THEN** a message of each workspace shows that workspace's own image

#### Scenario: Slack refuses the list
- **WHEN** Slack refuses the emoji list for a workspace, or the Mac is offline at the scheduled read
- **THEN** emoji that Brief already holds keep showing, the workspace's Settings row shows no failure, and Brief tries again at the next scheduled read

#### Scenario: Changed image
- **WHEN** Slack reports a new image for `:logo:` and the new image is not downloaded yet
- **THEN** messages show the old image, and show the new image after it is saved

### Requirement: Brief saves every custom emoji image one time
Brief SHALL download the image of every listed custom emoji of a connected workspace into the profile, whether or not an imported message uses it, and SHALL download each image one time until its address changes. Images that imported messages or reactions of the workspace use SHALL download before the others. Downloads SHALL happen only in background acquisition, never because a message is shown. Brief SHALL accept an image only when it is at most 2 MiB and its content is PNG, GIF, JPEG or WebP by its leading bytes; Brief SHALL refuse SVG and every other content, whatever the address or the declared type says. A refused or failed image SHALL leave its code as typed in readers. Brief SHALL try a failed image again later, at most 5 times for one address, with no action from the user. A try that could not reach the image host SHALL NOT count as one of the 5 and SHALL NOT mark the image as failed. Progress, failures and retries of emoji images SHALL NOT appear as a failure of the workspace's import.

#### Scenario: Images arrive in the background
- **WHEN** a workspace's list holds 1,160 images to download
- **THEN** all 1,160 are downloaded without the user opening any message, the ones that imported messages use first

#### Scenario: Opening a message downloads nothing
- **WHEN** the user opens a message whose custom emoji image is not saved yet
- **THEN** the message shows the code as typed and Brief makes no request because of that opening

#### Scenario: Hostile image content
- **WHEN** an emoji's address returns an SVG document, an HTML page or a file larger than 2 MiB
- **THEN** Brief saves nothing for that emoji and readers show its code as typed

#### Scenario: Temporary download failure
- **WHEN** an image download fails because the network is down
- **THEN** Brief tries it again later without the user's action, and the image shows after a successful try

#### Scenario: A day offline
- **WHEN** the Mac is offline for 24 hours while 500 images are still to download
- **THEN** none of them is given up, and all 500 download after the network returns

#### Scenario: Offline reading
- **WHEN** the Mac is offline and the user opens a message whose custom emoji images are saved
- **THEN** the images show

### Requirement: Saved custom emoji follow the workspace's retention
A saved custom emoji image SHALL stay after Slack stops listing that emoji, so that earlier messages keep showing it. Disconnect of a workspace that keeps its imported data SHALL keep its saved custom emoji and SHALL stop every emoji read and download for it. Disconnect that deletes the workspace's data, and deletion of the account, SHALL delete its custom emoji names and images with that data, and its images SHALL stop being readable at once. Delete from Brief of one message SHALL NOT delete any custom emoji. Reconnect of the same account SHALL continue with the emoji Brief already holds. Brief SHALL NOT delete saved custom emoji automatically to reclaim space.

#### Scenario: Emoji removed in Slack
- **WHEN** an administrator removes `:old-logo:` from the workspace after Brief saved its image
- **THEN** earlier messages with `:old-logo:` still show the image

#### Scenario: Disconnect keeping data
- **WHEN** the user disconnects a workspace and keeps its data
- **THEN** its retained messages still show their saved custom emoji, and Brief makes no further emoji request for that workspace

#### Scenario: Disconnect deleting data
- **WHEN** the user disconnects a workspace and deletes its data
- **THEN** its custom emoji names and image files are gone from the profile, and no image of it can be shown

#### Scenario: Reconnect
- **WHEN** the user signs in again to a workspace that was disconnected with its data kept
- **THEN** saved emoji show without a second download, and only new or changed emoji download

### Requirement: Custom emoji images are readable only by Brief's own window
Brief SHALL give a reader a saved custom emoji only as an opaque reference that names no file path, no emoji name and no workspace, and only for the emoji that occur in the Slack record being read. Only the top frame of a trusted Brief window SHALL be able to load a saved custom emoji image, and only as an image. An email's frame, any other child frame, a generic fetch and any other window SHALL be refused. Stored message text, search results, Ask context and the MCP tools SHALL be unchanged by this capability: they SHALL keep the code as typed and SHALL expose no emoji image or reference.

#### Scenario: Reference in a read
- **WHEN** a reader gets a Slack message that uses two saved custom emoji
- **THEN** the read names exactly those two emoji by opaque references, and no path or address crosses to the renderer

#### Scenario: Request from an email frame
- **WHEN** content inside an email's original view requests a saved custom emoji image by its reference
- **THEN** the request is refused

#### Scenario: Ask and search
- **WHEN** Ask or the MCP tools read a Slack message that has `:chef-kiss:`
- **THEN** they receive the text `:chef-kiss:` and no image, reference or new field
