# Contact Management Specification

## Purpose

Lets the user create, name, describe and delete Contacts, and decide which addresses, numbers and handles belong to whom (one identity may belong to several people). Everything stays in Brief, and no source is ever written.

## Requirements

### Requirement: The user can create a Contact
People SHALL offer **New contact**, which opens a dialog with:
- **Name:** required. Empty text and a placeholder such as "(No name)" are refused.
- **Relationship:** optional.
- **Groups:** checkboxes, with *New group*.
- **Identities:** any number of email addresses, phone numbers and handles.

An email SHALL be stored in Brief's normalized form, and a phone through Brief's one phone formatter with the Mac's region. A value that is not a valid email or phone SHALL be kept as a handle only when the user marks it as one; otherwise the dialog refuses it, says why and keeps everything else typed. While the user types an identity, the dialog SHALL say what Brief already holds for it:
- **Nothing:** it will be attached to the new Contact.
- **A Contact with no known name:** that Contact becomes the new one, with all its records.
- **A Contact with a name:** the user picks *Move to* the new Contact or *Share with both*, and nothing is created until they pick.

**Create contact** SHALL create one Contact, a person, and open nothing else. A Contact with no identity SHALL be listed in People and SHALL have a page whose conversation says there are no records with this person yet.

#### Scenario: A cousin known only by a WhatsApp number
- **WHEN** the user creates "Marta Silva", relationship "Cousin", with +351 912 345 678, and Brief holds that number as an unnamed Contact with 86 WhatsApp messages
- **THEN** one Contact named Marta Silva holds the number, its page shows the 86 messages, and no unnamed Contact for the number remains in People

#### Scenario: An address someone else holds
- **WHEN** the user adds silva.family@gmail.com, which Rui Silva's Contact holds, and picks *Share with both*
- **THEN** after Create, both Marta Silva and Rui Silva hold the address, and its records appear on both pages marked as from a shared address

#### Scenario: A person with no records yet
- **WHEN** the user creates "Dr. Ines Rocha" with no identity
- **THEN** People lists her as a person, her page opens with an empty conversation that says there are no records yet, and Search finds her by name

#### Scenario: Invalid phone
- **WHEN** the user types "555-01" as a phone
- **THEN** the dialog says it is not a valid phone number, keeps the name and other fields, and Create stays available only once the value is removed or marked as a handle

### Requirement: The user can name a Contact and say who they are
The Contact page SHALL let the user:
- **Set the name Brief uses.** This name SHALL title the Contact everywhere in Brief: People, the Contact page, Search, Inbox and Content rows and Ask's tools. It SHALL count as a verified name, because the user wrote it. Beside it, the page SHALL say which name the Contact's cards carry, when one does. Clearing it SHALL return the Contact to its automatic name.
- **Set one relationship**, meaning who this person is to the user. The user picks from a list of family, work and personal words, or types their own word of up to 40 characters. The relationship SHALL be shown under the name on the Contact page, in People rows and in the intro card. Clearing it SHALL remove it everywhere.

Neither SHALL be written to Apple Contacts, Google Contacts or any source.

#### Scenario: Naming a partner
- **WHEN** the user sets the name "Ana Morgan" and the relationship "Partner" on a Contact whose Apple card says "Ana L. Morgan"
- **THEN** People, Inbox rows and Ask's `get_contact` call her "Ana Morgan" with relationship "Partner", the rail says the Apple card says "Ana L. Morgan", and the Apple card is unchanged

#### Scenario: A sender cannot borrow the user's name
- **WHEN** the user named a Contact holding ana@example.com "Ana Morgan", and an unrelated address sends mail with the display name "Ana Morgan"
- **THEN** the unrelated sender's rows show its address, not "Ana Morgan"

#### Scenario: Own word
- **WHEN** the user types "Godmother" as the relationship
- **THEN** it is saved and shown as written

### Requirement: The user can attach and detach identities
The Contact page's identity panel SHALL offer **Attach identity…** and, on every identity, **Detach**. Each identity SHALL say how it came to the Contact: on a card, matched by Brief (with the existing rule names), attached by the user, or shared with the other holders it names.
- **Attaching** an identity another Contact holds SHALL ask whether to *move* it or *share* it.
- **Detaching** depends on how the identity came to the Contact:
  - attached by the user: it goes back to Brief's own rules;
  - matched by Brief: it becomes a Contact of its own, as a split does today;
  - shared: it leaves only this holder.

A detached identity on a card the Contact still holds SHALL stay detached through later imports, as a split does. Every attach and detach SHALL be durable and SHALL refresh the conversation, counts and People.

#### Scenario: A work address Brief missed
- **WHEN** the user attaches ana@studioana.design, held by no named Contact, to Ana Morgan
- **THEN** its 62 records join Ana's conversation, it reads "attached by you", and a reimport keeps it there

#### Scenario: Detaching a user attachment
- **WHEN** the user detaches ana@studioana.design from Ana Morgan
- **THEN** it returns to the Contact Brief's own rules give it, and Ana's conversation no longer shows its records

#### Scenario: Leaving a shared address
- **WHEN** person-2@example.invalid is shared by Ana and Pedro, and the user detaches it from Ana
- **THEN** only Pedro holds it, it is no longer marked shared, and Ana's page no longer shows its records

### Requirement: One identity can belong to several Contacts
An email, phone or handle SHALL be able to belong to more than one Contact (a **shared identity**). A shared identity:
- SHALL have at least two holders, and MAY carry a label of up to 60 characters chosen by the user;
- SHALL put each of its records on every holder's page and in every holder's counts, marked as from a shared address, number or handle, with the other holders named;
- SHALL NOT be evidence that its holders are one person, and SHALL never merge them;
- SHALL be found when the user searches any holder's name, and by its own value, returning every holder;
- SHALL appear in Inbox and Content rows under its label, else its own value, and SHALL NOT be shown under one holder's name;
- SHALL stop being shared, and become an ordinary identity of the remaining Contact, when only one holder remains.

#### Scenario: Parents' landline
- **WHEN** +1 (415) 555-0100 is shared by Helena and João Morgan with the label "Parents' home", and a message arrives from it
- **THEN** Helena's and João's pages each show it, marked as shared with the other, and an Inbox row for it reads "Parents' home"

#### Scenario: Shared address does not merge
- **WHEN** office-of-cio@acme.com is shared by Daniel Ortiz and Lena Park, and both of their Apple cards list it
- **THEN** Daniel Ortiz and Lena Park stay two Contacts

#### Scenario: Searching a holder
- **WHEN** the user searches "Helena"
- **THEN** Helena Morgan is found, and her records include those from the shared landline

### Requirement: The Identities page lists every identity and its holders
People SHALL link to an **Identities** page. It SHALL list every identity Brief holds, one row each: the value, its kind, its label when shared, the sources it was seen in, its item count and every Contact that holds it. The page SHALL offer scope tabs, each with its count:
- **All**
- **Shared**
- **Attached by you**
- **No name:** identities whose only holder has no known name.

The list SHALL be paged 50 rows at a time by cursor (see paged-lists). Each row SHALL offer **Change…**, which lets the user pick its holders (one or more) and set its label. Saving SHALL be refused, with nothing changed, when the identity's holders differ from the holders Change… showed. The page SHALL then say the holders changed and show the current ones for a new choice. While Brief is still gathering identities, the page SHALL say that the list is incomplete. When the list cannot be read, it SHALL say so with Retry and show no rows.

#### Scenario: Sharing from the Identities page
- **WHEN** the user opens Change… on +1 (415) 555-0100, checks Helena and João Morgan and sets "Parents' home"
- **THEN** the row shows both holders and the label, and the Shared tab's count goes up by one

#### Scenario: Holders changed while choosing
- **WHEN** Change… shows Helena as the only holder, and before the user saves, the identity is attached to Pedro from his Contact page
- **THEN** saving is refused with nothing changed, and Change… shows Helena and Pedro as the current holders

#### Scenario: Gathering not finished
- **WHEN** Contact projection is still pending for an account
- **THEN** the Identities page shows the identities gathered so far and says the list is incomplete

### Requirement: The user's Contact details are durable and local
Contacts the user created and everything the user set on a Contact SHALL survive relaunch, reimport, a full rebuild of derived Contact state, and Disconnect in either mode. That means the name, relationship, groups, attached and detached identities, shares, labels, hidden state and explicit attention overrides. Like split and merge decisions, they SHALL be removed only by the user, through the specific edit, Reset details or Delete contact. When Contacts holding user details are merged:
- the surviving Contact's own details SHALL win;
- an empty field SHALL take the other Contact's value;
- groups SHALL be combined.

This fold SHALL complete once the merge's regrouping pass runs, even when Brief quit after the merge was committed and before that pass ran. When a Contact is split, its details SHALL stay with the Contact that keeps its ID. The details SHALL be stored only on this Mac. They SHALL NOT be written to any source and SHALL NOT cause any network request. They leave the Mac only in Ask tool results sent to the backend the user chose (see brief-mcp-tools).

An attention override SHALL be anchored with the Contact's existing durable local details. A merge SHALL preserve the survivor's explicit override; when absent it SHALL adopt the merged Contact's override. A split SHALL keep it with the Contact retaining its details. Reset SHALL clear the Contact's explicit override across all of its constituent local profiles so an older merged profile cannot restore it. Hiding a Contact from People SHALL not mute its messages. Reset details and Delete contact SHALL remove the override, and their dialogs SHALL describe that consequence.

#### Scenario: Disconnect and reconnect
- **WHEN** the user disconnects Gmail deleting its data, and Ana Morgan's only identities came from Gmail
- **THEN** Ana Morgan is still listed with her name, relationship and groups and no records, and reconnecting Gmail brings her records back to the same Contact

#### Scenario: Merge of two edited Contacts
- **WHEN** the user merges "Pedro Morgan" (relationship Brother, group Close family) into a Contact with no details that is in group Friends
- **THEN** the merged Contact is called Pedro Morgan, relationship Brother, and is in Close family and Friends

#### Scenario: Quit before the merge's pass
- **WHEN** the user merges two edited Contacts and Brief quits before the regrouping pass runs, then Brief is relaunched
- **THEN** the pass runs, and the merged Contact shows the same folded name, relationship, groups and override as it would without the quit

#### Scenario: Write fails
- **WHEN** saving a Contact change fails
- **THEN** the page shows the error, nothing of that change is applied, and the previous details remain

### Requirement: A Contact can override inherited attention
The Contact details rail SHALL offer Always / Based on priorities / Never, show the effective choice and its provenance, and offer Reset when a personal override exists. Choosing a value SHALL create an explicit override even if it equals the inherited value. Reset SHALL remove the override and recompute inheritance. The same committed choice SHALL appear in Attention rules People and expanded Groups. The Contact's favorite action SHALL use the existing durable local Contact favorite, not create a separate attention favorite store.

#### Scenario: Freeze an inherited value
- **WHEN** a Contact inherits Always and the user explicitly selects Always
- **THEN** it becomes a personal override and remains Always after its Group or Favorites default changes

#### Scenario: Contact detail reset
- **WHEN** the user resets a personal Never choice on a Favorite
- **THEN** the Contact inherits the current Favorites default and other views and Prioritized Inbox refresh

#### Scenario: Hide and delete are distinct
- **WHEN** a Contact is hidden from People, an imported Contact's details are reset, or a created Contact is deleted
- **THEN** hiding keeps the override and does not mute, while Reset details or Delete contact clears the override and recomputes attention without deleting records

### Requirement: Suggested names can be reviewed without automatic approval
People SHALL offer All contacts, Known contacts and Unknown contacts status scopes with exact local counts, combining with existing person/service, group, search and paging controls. An unknown row SHALL lead with its stable identifier, show Unknown contact and its effective attention, and show an unapproved name as Name suggested with source attribution.

The Contact page SHALL expose source-attributed alternative names, their account/record/date provenance and an editable Name in Brief field. It SHALL do so in Contact details › Profile › Name in Brief (contact-conversation), reached through the header's Edit; the header SHALL NOT carry a separate Review name control. For a Contact without an approved or user-given name, the header's meta line SHALL say "No name yet" with the number of held suggestions, and Edit SHALL carry a name-to-review mark. The review SHALL offer, for each suggestion, its sources, View evidence and Dismiss suggestion. It SHALL also offer the name field, Approve name and Link to an existing contact…. Linking SHALL open the existing link review in the same pane.

Suggestions SHALL use held source facts only, exclude placeholders and Notes/Obsidian, remain text-safe, and SHALL NOT claim a best match based solely on frequency. Dismissal SHALL suppress the dismissed evidence through refresh and relaunch; genuinely different later evidence SHALL be eligible for review.

Approve name, and the first manual naming of an Unknown Contact through the Name in Brief editor, SHALL atomically save the valid user name and durable known-by-user state. Neither SHALL write an attention override. The Contact then stops using the Unknown contacts default and follows its Known inheritance (contact-groups).

The review SHALL have no attention control of its own: attention is the pane's Needs your attention section. While the name is not approved, that section SHALL show the Contact's current effective level, and approval's effect on it:
- with an explicit choice, that approval keeps it;
- otherwise, that approval releases the Unknown contacts default to the setting the Contact will inherit once known, with its provenance (for example Everyone else, a Group, Favorites or Services).

Approve name SHALL say it follows that section. A choice the user makes in the section, including Never, SHALL be saved at once as an explicit choice, as on any Contact, and approval SHALL keep it. An existing explicit override SHALL not be overwritten.

After approval, the review SHALL show the Contact's current effective attention and provenance, the same as the Needs your attention section. A later change, such as a Reset, an explicit choice or a Group change, SHALL update it, and "This contact stays muted" SHALL appear only while the current effective level is Never. Approval SHALL update official naming across Brief without changing source records, silently merging a different identity or requesting a provider.

A profile upgraded to this behavior SHALL clear, once, the Never overrides that an earlier build's name approval wrote by default. An override is cleared only when all of these hold:
- that Contact's latest name-approval receipt is not undone;
- it recorded no earlier explicit attention;
- it still matches the Contact's current approval-owned values;
- the Contact's override is still Never.

Every other override, including Nevers set through the Name in Brief editor, the Contact page or Attention rules, SHALL be kept as an explicit choice.

#### Scenario: Approve while muted
- **WHEN** an unknown email Contact uses Unknown contacts Never, Everyone else is Based on priorities, and the user approves its suggested name without changing attention
- **THEN** it becomes known with that user name and no override, its effective attention becomes Based on priorities from Everyone else, and its ID and history are preserved

#### Scenario: Approval preview shows the inherited setting
- **WHEN** the user opens Contact details for an unknown Contact with no explicit override that belongs to a local Group set to Never
- **THEN** Needs your attention shows that approval will leave it at Never inherited from that Group, and approving without a change saves no override

#### Scenario: Existing explicit Always
- **WHEN** an unknown Contact was explicitly Always before name approval
- **THEN** the pane shows Always and approval preserves it rather than replacing an earlier user choice

#### Scenario: Existing manual name editor
- **WHEN** the user first names an Unknown contact through the Name in Brief field
- **THEN** the name and known-by-user state commit together without an attention override when no earlier explicit attention exists, the Contact follows its Known inheritance, earlier explicit choices are preserved, and edits to already-Known contacts keep their inheritance

#### Scenario: Approval with a chosen setting
- **WHEN** the user selects Never in Needs your attention while the name is not approved, and then approves the name
- **THEN** Never is saved as an explicit choice when selected, approval keeps it and saves the name and known-by-user state together, and undoing the approval restores the earlier name state while the explicit Never stays

#### Scenario: Review reached without a header button
- **WHEN** the user opens an unknown Contact's page
- **THEN** the header shows "No name yet" and the marked Edit, there is no Review name control, and Edit opens Contact details with focus in the name review

#### Scenario: Link from the review
- **WHEN** the user activates Link to an existing contact… in the name review
- **THEN** the link review opens in the Contact details pane, previewing the existing Contact's policy as today, and Cancel returns to the name review

#### Scenario: Upgrade clears default Nevers written by approval
- **WHEN** a profile from an earlier build holds a Contact whose name approval wrote Never by default, with no earlier explicit attention, no Undo and no later edit, and this build opens it
- **THEN** that Never override is cleared once, the Contact follows its Known inheritance, its name and known-by-user state are unchanged, and later launches change nothing

#### Scenario: Upgrade keeps other Nevers
- **WHEN** the same profile holds a Never set through the Name in Brief editor, a Never set on a Contact page, and an approved Contact whose override was changed after approval
- **THEN** all three keep their overrides as explicit choices

#### Scenario: Failure and undo
- **WHEN** approval fails, or the user undoes a successful approval with no intervening conflicting edit
- **THEN** a failed action leaves every previous value intact, and Undo restores the previous approval-owned values, including the previous attention when an earlier build's approval set it, without changing source facts

#### Scenario: Intervening edit
- **WHEN** another committed contact edit supersedes the values an approval Undo would restore
- **THEN** Undo refuses the stale restoration and requests refreshed review

#### Scenario: Hostile or missing name
- **WHEN** a suggestion contains markup, is empty or is a placeholder
- **THEN** markup is displayed only as text, and empty/placeholder approval is refused while the user's other input is retained

#### Scenario: No suggestions or unavailable read
- **WHEN** no suggestion is held or the suggestion read fails
- **THEN** no fabricated name or empty-success state is shown; the header's meta line says "No name yet" with no count, manual naming/linking remains available where contact data is readable, and a failure offers Retry

#### Scenario: Reset after approval updates the result
- **WHEN** the user approves a name with Never and then presses Reset in Needs your attention while the approval result is still shown
- **THEN** the result and the section both show Based on priorities from Everyone else, the result no longer says the contact stays muted, and Undo stays available and refuses the stale restoration

### Requirement: Linking suggestions previews the existing contact's policy
Name review SHALL offer Link to existing contact, with search through the current contact resolver, source identity evidence and a before/after preview of ownership and effective attention. Name similarity SHALL not authorize a link. Confirmation SHALL move only the selected identity through the existing explicit attach/holder owner, retain the target's official name and explicit policy, and prevent an unknown-only approval default from being copied over that target. Other identities SHALL remain with their current holders; whole-Contact merging remains available through the existing explicit merge action. A previously explicit unknown Contact override SHALL be shown as a conflict and require choosing the existing target's policy or canceling. Shared identities SHALL use the existing holder-management flow, without selecting one holder or merging holders silently.

The existing nonblocking pending-decision behavior and durable redirects SHALL apply. Undo SHALL use the existing identity decision lifecycle and SHALL not reverse unrelated later choices. No provider or source group membership SHALL be changed.

#### Scenario: Link to a VIP
- **WHEN** an unknown identity is linked to a known Contact inheriting Always from Work VIPs
- **THEN** confirmation previews Always, that target retains its name/rules, and the linked identity follows its policy subject to message/conversation Never vetoes

#### Scenario: Same name is not confirmation
- **WHEN** two existing Contacts have similar names
- **THEN** both are distinct candidates with their held identities and neither is selected by an automatic merge

#### Scenario: Shared address
- **WHEN** an identity has multiple holders
- **THEN** review opens explicit holder management and does not silently move it to one proposed Contact

#### Scenario: Changed target while confirming
- **WHEN** the target's identity holders or attention generation changes after the preview
- **THEN** confirmation refuses the stale preview and requires a refresh without a partial mutation

### Requirement: The user can reset an imported Contact's details
A Contact Brief built from records (not created by the user) SHALL offer **Reset details…** and SHALL NOT offer Delete contact. Before it acts, the dialog SHALL list what is cleared and what stays, from the Contact's current details.

**Reset clears exactly:**
- the name the user gave, and the known-by-user state that naming or approval recorded;
- the relationship;
- the Contact's local Group memberships;
- identities the user attached to this Contact, and its holding of identities the user shared. A shared identity left with one holder stops being shared, and its label is removed;
- the attention override, across every local profile folded into the Contact.

**Reset keeps:**
- every source record, card and imported Group membership;
- the user's earlier splits and merges, and a person/service kind the user set;
- the hidden state, the Contact favorite and dismissed name suggestions;
- saved Ask chats.

After Reset, Brief SHALL group the Contact's identities by its own rules again, and SHALL recompute its name, known status and attention. A Contact that was known only through the user's name or approval SHALL become Unknown again and follow the Unknown contacts default. Reset SHALL change no source and SHALL make no network request.

Reset SHALL be refused, with nothing changed and a request to review again, when:
- the Contact's details or holders changed after the dialog's preview;
- the Contact was merged away;
- the Contact is one the user created.

A failed write SHALL leave every previous value intact.

#### Scenario: Resetting a colleague Brief built
- **WHEN** the user resets Tom Becker, whom Brief built from 846 Gmail and Slack records and the user named, placed in two Groups, set to Always and attached a second address to
- **THEN** the name, relationship, Groups, override and attached address are gone, the 846 records remain in Content and Search, Tom's identities appear as Brief's rules group them, and his favorite and kind are unchanged

#### Scenario: Reset keeps the hidden state
- **WHEN** a hidden imported Contact is reset
- **THEN** it stays hidden from People, and its page still offers Show in People

#### Scenario: Reset of an approved message-only Contact
- **WHEN** the user approved a suggested name for an Unknown Contact with no qualifying card and then resets it
- **THEN** it is titled by its stored identifier, is Unknown again, its suggestion is reviewable again, and it follows the Unknown contacts default with no override

#### Scenario: Reset after the details changed
- **WHEN** the user opens Reset details…, and before confirming, the Contact's name or Groups change or the Contact is merged
- **THEN** Reset is refused with nothing changed, and the dialog says the Contact changed and offers to review it again

#### Scenario: Reset refused for a created Contact
- **WHEN** any request asks to reset a Contact the user created
- **THEN** Brief refuses it, and the Contact and its details are unchanged

### Requirement: The user can hide a Contact from People
A Contact Brief built from records SHALL offer **Hide from People** while it is listed. Any hidden Contact SHALL offer **Show in People**. Hiding SHALL be immediate, need no confirmation and keep every detail the user set. A hidden Contact:
- SHALL NOT be listed in People, People counts, Group member counts or the attention rule totals;
- SHALL still be reached from Search, Inbox, Content, Today, links, saved chats and Ask's tools;
- SHALL keep its effective attention: hiding SHALL NOT mute it;
- SHALL say on its page that it is hidden, with **Show in People**.

Hide and Show SHALL be durable across relaunch, reimport, Disconnect and Reset. They SHALL change no source.

#### Scenario: Hide keeps the details
- **WHEN** the user hides Ana Morgan, named by the user, relationship Partner, in Close family, set to Always
- **THEN** People and Close family's count no longer include her, Search finds her, her page says she is hidden, and her name, relationship, Group and Always choice are unchanged

#### Scenario: Show again
- **WHEN** the user chooses Show in People on a hidden Contact
- **THEN** it is listed again with every detail it had

#### Scenario: Hidden Contact's messages
- **WHEN** a hidden Contact set to Always sends an eligible message
- **THEN** the message reaches Needs your attention as before

### Requirement: The user can delete a Contact they created
A Contact the user created SHALL offer **Delete contact…**, which explains before it acts what is removed and what stays. Deleting SHALL remove the Contact and every detail the user set on it. The identities it held SHALL go back to Brief's own rules, and their records SHALL stay. Deleting SHALL NOT change any source record, card, earlier split or merge decision, or saved Ask copy. A request to delete a Contact Brief built from records SHALL be refused with nothing changed.

A link to a deleted created Contact, from history, a saved chat or Back, SHALL say that the Contact no longer exists. It SHALL NOT open another Contact in its place. A Contact that absorbed the deleted Contact's identities is reached through those identities, not through the deleted ID.

#### Scenario: Deleting a Contact the user created
- **WHEN** the user deletes "Dr. Ines Rocha", created with no identity
- **THEN** she no longer exists anywhere in Brief

#### Scenario: Deleting a created Contact with identities
- **WHEN** the user deletes a created Contact holding uat-alpha@example.test, which three Gmail records carry
- **THEN** the address becomes a Contact by Brief's rules with its three records, and no empty Contact remains

#### Scenario: Old link to a deleted Contact
- **WHEN** the user follows Back to the page of a created Contact they deleted
- **THEN** the page says this Contact no longer exists and offers People, and no other Contact opens

#### Scenario: Delete refused for an imported Contact
- **WHEN** any request asks to delete a Contact Brief built from records
- **THEN** Brief refuses it, and the Contact and its details are unchanged

### Requirement: Preview a referenced Contact and open the profile

Brief SHALL offer the same preview for every person name in messages and conversations across sources, including Search, grounded Ask mentions, senders, recipients, quoted senders and the title of a direct conversation. A name that resolves to a Contact SHALL show that Contact. A name that resolves to no Contact SHALL show its recorded identifier, any source-suggested name labelled as the source's, its source and conversation, and a Find in People link. When the recorded identifier is an internal id that a person does not read, such as Slack's `slack:<team>:<user>`, the card SHALL show the source's profile name in its place. Find in People SHALL open People search for a value that People search matches for that identity and SHALL NOT create, recognize or name a Contact. A Slack app or bot SHALL NOT open a person preview. Only View profile and Find in People SHALL navigate inside the preview. Identity details SHALL stay plain. On hover or keyboard focus, the link SHALL be bold, blue and underlined. Brief SHALL preserve focus visibility, drafts and read state. It SHALL use stored facts, omit activity and avoid extra profile reads for shared holders. Message prose, group and channel titles SHALL NOT open a person preview.

#### Scenario: View the Contact selected in Search

- **WHEN** the user points to the selected mention or accesses it with the keyboard
- **THEN** only View profile opens the selected Contact from the card

#### Scenario: Read a tagged name in an answer

- **WHEN** a tagged name in an answer identifies the selected Contact for that question
- **THEN** the name offers that Contact's profile and preserves the answer's citations
- **AND** ungrounded text offers no profile link

#### Scenario: Preview a participant

- **WHEN** a message sender or recipient resolves to one Contact
- **THEN** the card shows the Contact's name, available identifying details and a separate View profile link

#### Scenario: Preview a participant with no Contact

- **WHEN** a WhatsApp group sender is recorded as a phone number with the suggested name "Lena" and no Contact holds that number
- **THEN** the card shows the number, "~ Lena" as the source's suggestion, WhatsApp and the group name, and a Find in People link
- **AND** the card shows no View profile link

#### Scenario: Preview a Slack sender with no Contact
- **WHEN** a Slack sender with the profile name "Lena Park" has no Contact
- **THEN** the card shows "Lena Park", Slack and the channel name, and a Find in People link
- **AND** the card does not show the stored `slack:<team>:<user>` identity

#### Scenario: Slack app
- **WHEN** a Slack message comes from an app or bot
- **THEN** its name opens no person preview

#### Scenario: Find in People

- **WHEN** the user activates Find in People on a card for a number with no Contact
- **THEN** Brief opens People with a search for that number
- **AND** no Contact is created, recognized or renamed

#### Scenario: Preview the title of a direct conversation

- **WHEN** the user hovers or focuses the title of a direct conversation whose other participant resolves to one Contact
- **THEN** the title shows the same card as a sender name in that conversation

#### Scenario: Group title stays plain

- **WHEN** the user hovers the title of a group conversation or channel
- **THEN** no person card opens

#### Scenario: Shared address

- **WHEN** several Contacts hold the participant's address
- **THEN** each holder has its own profile link, and choosing one does not attribute the message to that holder or read another profile first

#### Scenario: Unavailable Contact

- **WHEN** the Contact for a saved mention can no longer be read
- **THEN** the preview indicates that the Contact is unavailable and shows no profile link or View profile text

#### Scenario: Hover and focus the identity row
- **WHEN** the user hovers the avatar or name, or focuses the profile link with the keyboard
- **THEN** the avatar and identity stay unlinked and the identity has no underline
- **AND** only View profile or Find in People has link styling and a visible focus indicator on keyboard focus

#### Scenario: Other actions remain separate
- **WHEN** a Contact hover card appears beside a message or composer with another action
- **THEN** the profile link contains only View profile and its arrow, or only Find in People
- **AND** activation of the other action does not open the Contact profile

#### Scenario: Navigate from a channel participant
- **WHEN** the user focuses a resolved name and activates View profile
- **THEN** Brief opens that Contact with the conversation source and account hint
- **AND** Back restores the conversation and draft
