# markdown-viewers Specification

## Purpose

Give every Markdown body reader in Brief a consistent, safe and accessible presentation that remains readable during incremental Ask output.

## Requirements

### Requirement: Consistent Markdown formatting
Markdown body viewers SHALL display CommonMark paragraphs, six heading levels, emphasis, strong emphasis, nested ordered and unordered lists, blockquotes, inline and fenced code, thematic breaks and links. They SHALL also display GFM tables, strikethrough, autolinks and disabled task-list checkboxes. Plain text SHALL remain readable. Formatting SHALL preserve the text's order and hierarchy without changing stored source or answer text. In an Ask answer, soft line breaks SHALL follow normal Markdown paragraph behavior. In a source body, live or saved, each line break of the stored text SHALL show as a line break. Explicit hard breaks and code whitespace SHALL be preserved.

#### Scenario: Rich body across readers
- **WHEN** the same Markdown features appear in live Content, a saved source copy and an Ask answer
- **THEN** each viewer renders their semantic structure with consistent visual roles instead of showing formatting delimiters as ordinary prose

#### Scenario: Code and task lists
- **WHEN** a body contains fenced code, inline code, checked tasks and unchecked tasks
- **THEN** code retains literal text and whitespace, and task states are visible without offering a mutation

#### Scenario: Incomplete syntax
- **WHEN** Markdown ends inside emphasis, a link, a table row or a code fence
- **THEN** the available text remains readable without a rendering error or loss of earlier text

#### Scenario: Line breaks in a source body
- **WHEN** a stored source body has three lines separated by single line breaks, then a blank line, then one more line
- **THEN** the reader shows three lines, a gap and the last line

#### Scenario: Line breaks in an Ask answer
- **WHEN** an Ask answer has two lines of prose separated by a single line break
- **THEN** the viewer shows them as one paragraph

### Requirement: Markdown cannot execute or fetch content automatically
Markdown viewers SHALL omit raw HTML and SHALL NOT execute source or model markup, mount embedded media or load remote images. Markdown links SHALL open only on explicit user activation through Brief's existing external-URL boundary, with failures reported visibly. Unsupported, relative, fragment and unsafe destinations SHALL remain readable without navigation. Ordinary Markdown links SHALL NOT create local Content or saved-source routes; validated Ask citations retain their separate internal destinations. Resolved Obsidian wikilinks SHALL have one internal destination, and only in the live Content reader of an Obsidian note: activating one opens the linked note's live record in the same vault, as resolved when that note was imported. Unresolved or ambiguous wikilinks, and every wikilink in a saved source copy or an Ask answer, SHALL remain readable labels without navigation. Viewing, parsing and styling SHALL cause no network request.

#### Scenario: Hostile source or model output
- **WHEN** Markdown contains scripts, HTML event handlers, iframe markup, remote image syntax or a data URL
- **THEN** no executable markup, embedded resource or image is mounted and useful safe text remains readable

#### Scenario: Link activation
- **WHEN** a user activates an allowed HTTPS Markdown link by pointer or keyboard
- **THEN** Brief requests its opening through the existing external-URL boundary and never navigates the renderer directly
- **AND** a refused or failed open has a visible failure message

#### Scenario: Unsupported destination
- **WHEN** a Markdown link points to a local route, a fragment, a file, JavaScript or another unsupported destination
- **THEN** its label is readable and activating it cannot open a file or change the app's route

#### Scenario: Resolved wikilink in live Content
- **WHEN** a user activates a resolved wikilink by pointer or keyboard in a live Obsidian note
- **THEN** Content opens the linked note's record, without opening a file, calling the external-URL boundary or leaving the vault

#### Scenario: Wikilink in a saved copy
- **WHEN** an Ask answer's saved source copy of a note contains a wikilink
- **THEN** the link text is readable and activating it navigates nowhere

### Requirement: Markdown fits its reading pane
Body viewers SHALL use the existing local fonts and theme roles for headings, prose, links, quotes, code and tables in light and dark appearances. Prose and long tokens SHALL wrap within the reader. Wide tables and preformatted code SHALL remain fully reachable through contained horizontal scrolling without widening the page. Links, citations and overflow regions SHALL be keyboard accessible with visible focus. No full body SHALL be silently shortened for presentation.

#### Scenario: Compact pane and zoom
- **WHEN** a long body with a wide table and long code lines is viewed in Inbox's narrow pane or at 200 percent zoom
- **THEN** prose stays inside the pane, every table column and code character can be reached, and actions remain usable

#### Scenario: Large body offline
- **WHEN** a stored body of at least 117,564 characters is viewed offline in either appearance
- **THEN** the full body is rendered with readable contrast using local assets

### Requirement: Compact Markdown previews show readable text
Ask citation preview cards SHALL derive their compact excerpts from parsed Markdown text, preserving readable words in order and omitting formatting delimiters and raw HTML. They SHALL indicate omitted text and remain previews of the frozen copy, without fetching a live record or changing stored bytes. Markdown link labels SHALL be readable without adding a nested interactive link inside the source preview. Citation excerpts SHALL be bounded readable text without rendering images, media, embedded links or raw HTML as interactive content.

#### Scenario: Preview ends inside formatting
- **WHEN** a saved body contains emphasis, a link, a heading or code at the preview boundary
- **THEN** its citation excerpt shows readable text rather than a cut Markdown delimiter or link destination, and View saved copy opens the full saved evidence

#### Scenario: Citation excerpt contains links and media
- **WHEN** a cited saved body contains links, image syntax, raw HTML or a long formatted passage
- **THEN** the citation card shows a bounded readable excerpt with omitted text indicated, no nested links and no automatic resource loading
- **AND** opening the full saved copy preserves its stored Markdown bytes

### Requirement: Local media is separate from Markdown authority
Live Content readers SHALL display authorized local attachment media through a sibling library component without changing the Markdown viewer's prohibition on raw HTML, embedded media and automatic remote-resource loading. Markdown text, model output and saved Ask source copies SHALL NOT authorize attachment access or become media-resource URLs. Adding media beside a live body SHALL preserve its existing formatting, citations, copy text and body availability notices.

#### Scenario: Live attachment beside hostile Markdown
- **WHEN** a live record has an available photo and a body containing remote image syntax, local-resource URLs, scripts or an iframe
- **THEN** the source-authorized photo appears in the separate media section
- **AND** the Markdown references mount no image, video, executable markup or resource

#### Scenario: Model output and frozen copies
- **WHEN** an Ask answer or saved source copy contains image syntax or a local media URL
- **THEN** its Markdown viewer remains inert and no live media grant, download or lookup is requested

#### Scenario: Prose alongside media
- **WHEN** a formatted body is shown beside available attachments
- **THEN** its headings, tables, code, citation behavior and copied Markdown stay consistent with the shared text viewer

### Requirement: Obsidian link and embed syntax renders readably
Markdown viewers SHALL recognize Obsidian wikilinks (`[[target]]`, `[[target#heading]]`, `[[target|text]]`) and embeds (`![[target]]`), and never show them as bracketed source text. A wikilink SHALL display its display text when it has one, otherwise its target. An embed SHALL display as a labelled reference to its target and SHALL NOT load, mount or read the embedded file or note. Any media display happens only in the separate gallery (content-media). In the live Content reader of an Obsidian note, an embed of a resolved note SHALL behave as a resolved wikilink to that note. Wikilink and embed syntax inside code SHALL remain literal. Compact previews SHALL show the same readable text. The same recognition SHALL apply wherever the syntax appears, in live Content, saved source copies and Ask answers, so no viewer disagrees about a body.

#### Scenario: Alias and heading
- **WHEN** a body contains `[[Project Plan#Risks|the risks]]`
- **THEN** the viewer shows "the risks" as a link-styled label, not the brackets or the target text

#### Scenario: Image embed
- **WHEN** a body contains `![[diagram.png]]`
- **THEN** the viewer shows a readable reference to `diagram.png` and loads no image

#### Scenario: Wikilink in code
- **WHEN** inline or fenced code contains `[[target]]`
- **THEN** it is shown literally inside the code

### Requirement: Source bodies keep their source's formatting
A viewer of a source body SHALL present the stored text by the rules of its source, without changing the stored text. A plain-text body (iMessage, Apple Notes, a plain-text email, a plain event description) SHALL show every character as typed: no character sequence SHALL become a heading, list, rule, table, emphasis or code, and no text SHALL be omitted, including text between angle brackets. A WhatsApp body SHALL show WhatsApp's own marks as WhatsApp does: bold, italic, strikethrough, monospace, inline code, bulleted and numbered lists and quotes; all other text SHALL be literal. A Slack body SHALL show bulleted lists with their nesting levels, SHALL end a quote at the end of its line, SHALL keep every line of a code block and SHALL show a known emoji code as its emoji. A Slack body and a Slack reaction SHALL show the code of a custom emoji of the message's workspace as that emoji's saved image, inline at text size, when Brief holds the image (slack-custom-emoji); the image's text alternative SHALL be the code as typed, and copied text SHALL hold the code. A custom emoji that is an alias SHALL show what its target shows. A custom emoji name in any script SHALL be recognized. A standard emoji code SHALL keep its standard emoji when a custom emoji has the same name. An unknown emoji code, and a custom code whose image Brief does not hold or cannot show, SHALL stay as typed, with no placeholder and no broken-image mark. A saved custom emoji image SHALL come only from Brief's own store: showing it SHALL cause no network request. While the system asks for reduced motion, an animated custom emoji SHALL show as a still image. A compact preview, a saved source copy and an Ask answer SHALL keep a custom code as typed. In every source body an absolute HTTPS link SHALL stay activatable through the existing external-URL boundary, and the rules that omit raw HTML and every image that the body's own text names SHALL apply unchanged. A saved mail or calendar copy that does not record its body's format SHALL keep the standard Markdown reading; any other saved copy without a recorded format SHALL read by its source's rule.

#### Scenario: Plain text that looks like Markdown
- **WHEN** an iMessage body has the lines `1) Sushi`, `# 1 pick is tacos` and `Put <your name> on the booking`
- **THEN** the reader shows those three lines as typed, with no list, no heading and no missing text

#### Scenario: Signature in a plain-text email
- **WHEN** a plain-text email has the lines `Thanks,`, `Ana` and `--` followed by three signature lines
- **THEN** every line shows on its own line and no line becomes a heading

#### Scenario: WhatsApp marks
- **WHEN** a WhatsApp body has `*Saturday plan*`, `_10:30_`, `~Bring cash~`, a two-item `- ` list and then a line with a triple-backtick code
- **THEN** the reader shows bold, italic and struck text, a two-item list, and the code in monospace on its own line after the list

#### Scenario: Punctuation that is not a mark
- **WHEN** a WhatsApp or Slack body contains `2 * 3 * 4`, `snake_case_name` and a single `~`
- **THEN** the reader shows those characters as typed

#### Scenario: Slack nested list
- **WHEN** a Slack body has two `•` lines and, between them, two `◦` lines indented by 4 spaces
- **THEN** the reader shows a two-item list whose first item holds a nested two-item list

#### Scenario: Slack quote and code block
- **WHEN** a Slack body has a `>` quote line, then a reply line, then a code block whose first code line shares the line of its opening fence
- **THEN** the quote holds only its own line, the reply shows as ordinary text, and the code block shows every code line

#### Scenario: Slack emoji codes
- **WHEN** a Slack body or reaction has `:+1:` and a custom code that Brief does not know
- **THEN** the reader shows the thumbs-up emoji and shows the custom code as typed

#### Scenario: Saved custom emoji in a body and a reaction
- **WHEN** a Slack message has the body `Nice :chef-kiss:` and a reaction `chef-kiss`, and Brief holds the image of the workspace's `chef-kiss` emoji
- **THEN** Content detail and Chat show `Nice` followed by the image at text size, and the reaction chip shows the image with its count
- **AND** copying the body gives `Nice :chef-kiss:`, and no network request occurs

#### Scenario: Custom emoji not held
- **WHEN** a Slack body has `:chef-kiss:` and the image is not downloaded yet, failed to download, or its file is missing
- **THEN** the reader shows `:chef-kiss:` as typed and no broken-image mark

#### Scenario: Alias of a standard emoji
- **WHEN** the workspace defines `:shipit-now:` as an alias of `rocket` and a body has `:shipit-now:`
- **THEN** the reader shows the rocket emoji as a character

#### Scenario: Custom name equal to a standard name
- **WHEN** the workspace defines a custom emoji named `tada` and a body has `:tada:`
- **THEN** the reader shows the standard party-popper emoji

#### Scenario: Emoji code inside code
- **WHEN** a Slack body has `:chef-kiss:` inside inline code or a code block, and Brief holds that emoji's image
- **THEN** the code shows `:chef-kiss:` as typed

#### Scenario: Animated custom emoji with reduced motion
- **WHEN** the system's reduced-motion setting is on and a body has an animated custom emoji that Brief holds
- **THEN** the reader shows a still image of it

#### Scenario: Custom emoji in a preview, a saved copy and another workspace
- **WHEN** a message with `:chef-kiss:` shows in an Inbox row preview, in a saved source copy of an Ask answer, or the code occurs in a message of a different workspace that has no such emoji
- **THEN** each shows `:chef-kiss:` as typed

#### Scenario: Hostile plain text
- **WHEN** a plain-text or chat body contains script markup, an image syntax or a `javascript:` link
- **THEN** the markup shows as text or is omitted under the existing rule, no image loads and no link navigates

#### Scenario: Older saved copy
- **WHEN** a saved copy of a plain-text email was made before the copy recorded its body's format
- **THEN** the copy opens without an error and shows the standard Markdown reading

#### Scenario: Older saved iMessage copy
- **WHEN** a saved copy of an iMessage body `# hi` was made before the copy recorded its body's format
- **THEN** the copy shows `# hi` as typed and no heading

### Requirement: Obsidian callouts and highlights render readably
In an Obsidian note body, live or saved, a viewer SHALL show a callout (a quote whose first line is `[!type]` with an optional title) as a labelled block with its type, its title and its text, and SHALL NOT show the `[!type]` marker. It SHALL show `==text==` as highlighted text without the delimiters. Callout and highlight syntax inside code SHALL remain literal. The same syntax in any other source body or in an Ask answer SHALL NOT become a callout or a highlight. Compact previews SHALL show the callout's title and text and the highlight's text as readable words.

#### Scenario: Callout with a title
- **WHEN** an Obsidian note has `> [!warning] Deadline` followed by `> Freeze is ==Friday==`
- **THEN** the reader shows a block labelled Warning with the title Deadline and the text "Freeze is Friday", with Friday highlighted

#### Scenario: Callout syntax in code
- **WHEN** an Obsidian note has `> [!note]` or `==text==` inside inline or fenced code
- **THEN** the code shows the characters as typed

#### Scenario: Same characters in another source
- **WHEN** an iMessage body contains `==soon==`
- **THEN** the reader shows `==soon==` as typed

### Requirement: Inspect HTTP links in source bodies

Brief SHALL let the reader inspect an absolute HTTP web link without credentials in any source body. Brief SHALL keep the original destination and SHALL only request the HTTPS version after explicit confirmation.

#### Scenario: Review a link in a message

- **WHEN** the reader selects a labeled HTTP link or a bare HTTP address
- **THEN** Brief shows the original address without navigation
- **AND** only **Open HTTPS version** requests the secure address through the existing URL boundary

### Requirement: Review web addresses across readers

Ask, source readers and original email SHALL show web links and require explicit confirmation before requesting the HTTPS equivalent of an HTTP address.

#### Scenario: Follow an HTTP link

- **WHEN** the reader selects an HTTP link
- **THEN** Brief shows the original address and offers to open its HTTPS version without automatic navigation
