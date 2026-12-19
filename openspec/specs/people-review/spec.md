# people-review Specification

## Purpose
People Review is the one queue for decisions about who a sender is. It collects new senders, possible duplicate Contacts and suggested Groups, and it gives each item a small set of answers. It uses the existing Contact, Group and attention rules and adds no rule of its own.

## Requirements

### Requirement: Review collects pending People decisions in one queue

People SHALL have a Review tab with 3 sections in this order: New senders, Possibly the same person, and Suggested group. Each section SHALL show its count. The tab label and the sidebar People item SHALL show the total count when it is more than 0.

Queue membership SHALL be:

- **Possibly the same person:** an Unknown Contact with a current name suggestion that the existing name-link rule matches to exactly 1 Known Contact, or one group of eligible people with matching card names.
- **New senders:** an Unknown Contact of kind person that is not hidden, has no personal attention choice, has 1 or more held incoming Direct messages in the last 30 days, and is not in the section above.
- **Suggested group:** a pending Group suggestion.

An item SHALL be in 1 section only. New senders SHALL be in order of their latest Direct message, newest first. A section SHALL show its first rows and a control to show more, in pages of 50 at most. Review SHALL NOT start a model run, a source read or a provider write.

#### Scenario: A new sender enters the queue
- **WHEN** an Unknown person with no personal choice sends the user a one-to-one message that Brief holds
- **THEN** the sender is in New senders, and the tab count and the sidebar count increase by 1

#### Scenario: A newsletter does not enter the queue
- **WHEN** an Unknown sender has only Broadcast or Cc messages in the last 30 days
- **THEN** the sender is not in the queue and stays muted by the Unknown default

#### Scenario: A name match is a duplicate item, not a new sender
- **WHEN** an Unknown sender has a suggested name that matches exactly 1 Known Contact
- **THEN** the sender is in Possibly the same person only

#### Scenario: An old message leaves the queue
- **WHEN** the latest Direct message from an undecided Unknown sender is more than 30 days old
- **THEN** the sender is not in New senders, stays muted, and stays reachable in All contacts under Unknown senders

### Requirement: A new sender gets one decision card with four answers

The selected new sender SHALL show one card with: the sender's identifier, a suggested name with its source when one exists, the fact that the sender is muted as an unknown sender, the latest held message with its source and time, the count of messages to the user, and a link that opens the conversation.

The card SHALL offer these 4 answers in this order:

1. **A person I know:** a name field (filled with the suggestion when one exists), an optional Group, and Add to People. Before the save, the card SHALL show the level and the source that the person will have.
2. **Someone I already have:** Choose a person, then a confirmation that names the chosen Contact.
3. **A service, not a person:** Mark as a service.
4. **Nobody I need to hear from:** Keep muted.

Each answer SHALL use the existing rule for its effect: answer 1 approves the name, makes the Contact Known and adds the Group membership; answer 2 merges the sender into the chosen Contact; answer 3 sets the Contact kind to service; answer 4 stores a personal Never choice. No answer SHALL change a source record. After a saved answer, the item SHALL leave the queue and the next item SHALL be selected.

Keys A, S, V and M SHALL select the 4 answers when focus is not in a text field and no input method composition is active.

#### Scenario: Add a person to a Group
- **WHEN** the user keeps the suggested name "Dana Whitfield", chooses the Group School parents (By priority) and activates Add to People
- **THEN** the Contact is Known with that name, is a member of School parents, has the level By priority from School parents, and is no longer in the queue

#### Scenario: Result line before the save
- **WHEN** the user selects A person I know and chooses no Group
- **THEN** the card says that the person's messages will reach the user By priority, from Everyone else, or the current default for Everyone else

#### Scenario: Attach to an existing Contact
- **WHEN** the user chooses the existing Contact Priya Raman and confirms
- **THEN** the sender's identity belongs to Priya Raman, Priya Raman's level applies, and the sender's messages show under that Contact

#### Scenario: Keep muted
- **WHEN** the user activates Keep muted
- **THEN** the Contact has a personal Never choice, leaves the queue, and shows on the board under Never with Review again

#### Scenario: Typing does not select an answer
- **WHEN** focus is in the name field and the user types the letter "s"
- **THEN** the field receives the letter and the selected answer does not change

#### Scenario: The Group step fails
- **WHEN** the name approval is saved and the Group membership write fails
- **THEN** the Contact stays Known, the card shows the error and offers Retry for the Group, and no partial state is reported as complete

### Requirement: Duplicate and suggested Group items use their existing reviews

An Unknown sender in Possibly the same person SHALL show the 2 Contacts, the reason for the match with its source, and the level that will apply after a link. It SHALL offer The same person and Different people. The same person SHALL link through the existing name-link confirmation. Different people SHALL dismiss the suggestion so that the item does not return for the same evidence.

A Suggested group item SHALL open the existing Group suggestion review in the Review pane, with the same edit, create and dismiss behavior as before this change.

#### Scenario: Confirm a duplicate
- **WHEN** the user activates The same person for "Sam Okafor" and an Unknown sender with that name on a Google card
- **THEN** the sender's identity belongs to Sam Okafor and the item leaves the queue

#### Scenario: Reject a duplicate
- **WHEN** the user activates Different people
- **THEN** the 2 Contacts stay separate, the item leaves the queue, and the same suggestion does not put it back

#### Scenario: Open a suggested Group
- **WHEN** the user selects a Suggested group item
- **THEN** the pane shows the suggested name, members and priority with the existing create and dismiss controls

### Requirement: Skip and Undo keep the user in control

Review SHALL offer Skip for now, which moves to the next item and writes nothing. A skipped item SHALL stay in the queue and in the count. Review SHALL show which item is next.

Review SHALL offer Undo the last decision for the last saved answer of the current visit, when that answer has an undo in the existing rules. Undo SHALL restore the Contact's earlier state and SHALL put the item back in the queue. When no decision can be undone, the control SHALL be unavailable.

Review again on the board SHALL open Review on that sender. The stored Never choice SHALL stay until the user saves another answer.

#### Scenario: Skip
- **WHEN** the user activates Skip for now on item 1 of 15
- **THEN** item 2 is selected, the count stays 15, and no Contact changes

#### Scenario: Undo a service mark
- **WHEN** the user marks a sender as a service and then activates Undo the last decision
- **THEN** the Contact kind is person again and the sender is in New senders again

#### Scenario: Review again
- **WHEN** the user activates Review again on a sender under Never
- **THEN** Review opens with that sender's card, and the sender stays muted until the user saves another answer

### Requirement: Review states are honest

When the queue is empty, Review SHALL say that no decisions wait and SHALL offer a link to All contacts. When Contact recognition is incomplete, Review SHALL say that the list can be incomplete and SHALL NOT present a count of 0 as confirmed. When the queue cannot be read, Review SHALL show the failure with Retry, and the other 2 tabs SHALL stay usable. When an item changes before the user answers, Brief SHALL refuse the stale answer, reload the item and keep the user's typed name.

#### Scenario: Empty queue
- **WHEN** no item waits and recognition is complete
- **THEN** Review says that no decisions wait, and the tab and the sidebar show no count

#### Scenario: Recognition is incomplete
- **WHEN** Contact recognition has not completed
- **THEN** Review shows the items it has and says that more can appear

#### Scenario: Stale answer
- **WHEN** a source refresh changes the sender's suggestion while the card is open and the user activates Add to People
- **THEN** Brief does not save, shows the current suggestion, and keeps the name the user typed

#### Scenario: Read failure
- **WHEN** the queue read fails
- **THEN** Review shows the failure with Retry, and Attention rules and All contacts open as usual

### Requirement: Review similar card names together
Brief SHALL suggest normalized multiword personal card names, including reversed order or an omitted middle name. It SHALL exclude generic names, Services, message-only names, nicknames and fuzzy spelling. People and Contact profiles SHALL open the same group with source, identifier and reason for comparison. Skip SHALL write nothing. Keep separate SHALL dismiss the current group.

#### Scenario: Select part of a group
- **WHEN** the user selects two of four candidates and confirms
- **THEN** only the selected Contacts merge and the others stay separate

#### Scenario: A candidate changes
- **WHEN** a reviewed selection is stale or no longer available
- **THEN** Brief refuses the change without partial writes and offers a fresh review

#### Scenario: A split rules out one pair
- **WHEN** two Contacts that the user split both match a third Contact
- **THEN** Review offers each eligible pair separately and never groups the split pair together
