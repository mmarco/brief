# app-resilience Specification

## Purpose
What Brief does when one of its own processes fails: a crashed main window, a source run that stops making progress, and a dev log that grows without bound.

## Requirements

### Requirement: A crashed main window is reloaded once
When the main window's renderer process is gone (crashed, killed or out of memory), Brief SHALL reload the window once, at the route it showed, without restarting the main process, the workers or any source run. If the reloaded renderer is gone again within one minute, Brief SHALL NOT reload it a second time; it SHALL leave the window in its error state and log the event. A window that is unresponsive (its renderer is alive but not answering) SHALL NOT be reloaded automatically; `main.log` SHALL record when it becomes unresponsive and when it answers again. The location a crashed renderer showed SHALL NOT be restored by the next launch (app-navigation-history); the reload in the same run still opens it.

#### Scenario: The renderer crashes while an import runs
- **WHEN** the main window's renderer process is killed while a source import is running
- **THEN** the window reloads to the same route within a few seconds, the import continues from its committed progress, and nothing stored changes

#### Scenario: The renderer crashes again at once
- **WHEN** the reloaded renderer is gone again within one minute
- **THEN** no further reload happens, and `main.log` records both events with a `[window]` prefix and no page content

#### Scenario: A hung renderer
- **WHEN** the renderer stops answering but its process is alive
- **THEN** Brief does not reload it, `main.log` records `[window]` lines when it becomes unresponsive and when it answers again, and the user may quit and relaunch as today

#### Scenario: The next launch after a crash
- **WHEN** the renderer crashed on a page, was reloaded there, and the user quits without navigating
- **THEN** the next launch opens Today rather than the page that crashed

### Requirement: The dev log is rotated
The dev bundle's `main.log` SHALL be rotated when it exceeds a fixed size, keeping a bounded number of earlier files beside it, so the directory never grows without bound. Rotation SHALL lose at most the lines written during the rotation itself and SHALL never block the main thread on disk space. A packaged build's logging is unchanged by this requirement.

#### Scenario: The log passes the size limit
- **WHEN** `main.log` grows past the limit during a session
- **THEN** it is renamed to the next numbered earlier file, a new `main.log` starts, the oldest file beyond the kept count is deleted, and the `[boot]` line of the current session can still be found across the kept files
