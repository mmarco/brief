# UI component library

## Purpose

Give Brief contributors a single catalog of shipped components and give designers a matching Subframe reference.

## Requirements

### Requirement: Shipped component catalog

Storybook SHALL show production components, including shared controls, feature components, composers, and full screens.

#### Scenario: Reuse a shipped component

- **WHEN** a contributor finds a component in the catalog
- **THEN** the story identifies the renderer owner and shows the implementation used in Brief

### Requirement: Isolated examples

Stories SHALL use fictional data in the browser and support the renderer's light and dark appearances.

#### Scenario: Exercise a composer

- **WHEN** a contributor interacts with a composer in a story
- **THEN** the component responds locally without accessing a profile or sending a message

### Requirement: Maintain the library from code

Agent guidance SHALL direct contributors to reuse components, maintain colocated stories, and derive the shipped Subframe library from merged stories.

#### Scenario: A shipped UI state changes

- **WHEN** a contributor changes a visible component state
- **THEN** the contributor updates its story and uses the merged story to reconcile the Subframe reference
