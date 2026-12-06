import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { collectControlSites, parseControlSites } from '../scripts/component-census';
import {
  collectButtonRegionRules,
  collectRendererSourceText,
  collectRulePreludes,
  collectStyleOverrides,
  findUnknownButtonClasses,
  parseRulePreludes,
  inspectButtonRegionRules,
  parseButtonRegionRules,
  selectsBareButton,
  controlShape,
  inspectControlAdoption,
  inspectStyleOverrides,
  parseStyleOverrides,
  type ControlException,
  type StyleException,
} from '../scripts/lib/componentAdoption';

it('rejects a new raw ordinary action with its exact owner and location', () => {
  const rows = parseControlSites('function NewFlow(){return <button>Save</button>}', 'src/renderer/src/NewFlow.tsx');
  expect(inspectControlAdoption(rows, [])).toEqual([
    expect.objectContaining({ path: 'src/renderer/src/NewFlow.tsx', owner: 'NewFlow', line: 1, kind: 'raw-button' }),
  ]);
});

it('rejects private modifier assembly by a caller and permits the foundation owner', () => {
  const source = 'const Action=()=> <Button className="brief-ui-button--icon" />';
  expect(inspectControlAdoption(parseControlSites(source, 'src/renderer/src/Caller.tsx'), [])).toEqual([
    expect.objectContaining({ kind: 'private-modifier' }),
  ]);
  expect(inspectControlAdoption(parseControlSites(source, 'src/renderer/src/components/ui/button.tsx'), [])).toEqual(
    [],
  );
});

it('rejects legacy global skin classes on shared actions', () => {
  const caller = 'src/renderer/src/Caller.tsx';
  for (const source of [
    'const A=()=> <Button variant="secondary" className="secondary" />',
    'const A=()=> <IconButton className="compact x" />',
    "const A=()=> <Button className={`compact${a ? '' : ' secondary'}`} />",
    "const A=()=> <Button className={a ? 'compact' : 'compact secondary'} />",
  ]) {
    expect(inspectControlAdoption(parseControlSites(source, caller), [])).toEqual([
      expect.objectContaining({ path: caller, kind: 'legacy-skin-class' }),
    ]);
  }
  expect(
    inspectControlAdoption(
      parseControlSites(
        'const A=()=> <Button className="brief-ui-button-host chat-favorite-button--compact" />',
        caller,
      ),
      [],
    ),
  ).toEqual([]);
  const native = parseControlSites('const A=()=> <button className="compact">Go</button>', caller);
  expect(
    inspectControlAdoption(native, [
      { path: caller, shape: controlShape(native[0]!), count: 1, reason: 'Reviewed native control.' },
    ]),
  ).toEqual([]);
  expect(
    inspectControlAdoption(
      parseControlSites(
        "const A=()=> <Button className={cn('x', size === 'compact' && 'y')} />",
        'src/renderer/src/components/ui/button.tsx',
      ),
      [],
    ),
  ).toEqual([]);
});

it('requires a recorded reason for stylesheet rules that restyle shared controls', () => {
  const path = 'src/renderer/src/styles/screen.css';
  const css = [
    '/* .brief-ui-button in a comment does not count */',
    '.a .brief-ui-button { color: red; }',
    '.plain { color: blue; }',
    '@media (pointer: coarse) {',
    '  .b.brief-ui-icon-button { min-width: 44px; }',
    '}',
    ':where(button:not(.brief-ui-button, .linklike)):hover { color: blue; }',
  ].join('\n');
  const found = parseStyleOverrides(css, path);
  expect(found).toEqual([
    { path, selector: '.a .brief-ui-button' },
    { path, selector: '.b.brief-ui-icon-button' },
  ]);
  expect(inspectStyleOverrides(found, [])).toEqual([
    expect.objectContaining({ path, kind: 'unrecorded-style-override' }),
    expect.objectContaining({ path, kind: 'unrecorded-style-override' }),
  ]);
  const records: StyleException[] = found.map((entry) => ({ ...entry, pattern: 'sizing', reason: 'Reviewed.' }));
  expect(inspectStyleOverrides(found, records)).toEqual([]);
  expect(inspectStyleOverrides(found.slice(0, 1), records)).toEqual([
    expect.objectContaining({ path, kind: 'stale-style-exception' }),
  ]);
});

it('finds region rules that can reach every button, including shared controls', () => {
  for (const selector of [
    '.chat-page button',
    '.list > button:hover',
    '.thread :is(a, button)',
    '.reader :where(.history button, .toggle)',
    '.status button + button',
    ':where(button):focus-visible',
  ]) {
    expect(selectsBareButton(selector), selector).toBe(true);
  }
  for (const selector of [
    'button.reader-attachment',
    '.row button[aria-pressed="true"]',
    '.chat-page button.chip',
    ':where(button:not(.brief-ui-button, .linklike)):hover',
    '.my-button',
    '.list button .icon',
  ]) {
    expect(selectsBareButton(selector), selector).toBe(false);
  }
  const path = 'src/renderer/src/styles/region.css';
  const found = parseButtonRegionRules(
    [
      '/* .x button */ .x button { color: red; } .y button.ok { }',
      '.card > button { margin-right: 12px; }',
      '.row button + button { margin-left: 8px; order: 2 }',
      '.wrap > button { max-width: 100%; white-space: normal; text-align: left; }',
      '.mixed > button { margin: 0; padding: 4px; }',
    ].join('\n'),
    path,
  );
  expect(found).toEqual([
    { path, selector: '.x button' },
    { path, selector: '.mixed > button' },
  ]);
  expect(inspectButtonRegionRules(found, [])).toEqual([
    expect.objectContaining({ kind: 'unrecorded-button-rule' }),
    expect.objectContaining({ kind: 'unrecorded-button-rule' }),
  ]);
  const records: StyleException[] = found.map((entry) => ({ ...entry, pattern: 'region-skin', reason: 'Backlog.' }));
  expect(inspectButtonRegionRules(found, records)).toEqual([]);
  expect(inspectButtonRegionRules(found.slice(1), records)).toEqual([
    expect.objectContaining({ kind: 'stale-button-rule', owner: '.x button' }),
  ]);
});

it('checks the current stylesheets against recorded button region rules', () => {
  const records = JSON.parse(
    readFileSync(resolve('docs/designs/component-button-region-rules.json'), 'utf8'),
  ) as StyleException[];
  expect(inspectButtonRegionRules(collectButtonRegionRules(resolve('src/renderer/src')), records)).toEqual([]);
});

it('checks the current stylesheets against recorded style exceptions', () => {
  const exceptions = JSON.parse(
    readFileSync(resolve('docs/designs/component-style-exceptions.json'), 'utf8'),
  ) as StyleException[];
  expect(inspectStyleOverrides(collectStyleOverrides(resolve('src/renderer/src')), exceptions)).toEqual([]);
});

it('permits a documented specialized shape but rejects growth or a stale exception', () => {
  const rows = parseControlSites(
    'const Row=()=> <button role="option" className="record-row">Record</button>',
    'src/renderer/src/Row.tsx',
  );
  const exceptions: ControlException[] = [
    {
      path: rows[0]!.path,
      shape: controlShape(rows[0]!),
      count: 1,
      reason: 'Named row preserves option navigation and selection.',
    },
  ];
  expect(inspectControlAdoption(rows, exceptions)).toEqual([]);
  expect(inspectControlAdoption([...rows, ...rows], exceptions)).toEqual([
    expect.objectContaining({ kind: 'exception-count' }),
  ]);
  expect(inspectControlAdoption([], exceptions)).toEqual([expect.objectContaining({ kind: 'exception-count' })]);
});

it('keeps native input, select, textarea and label compositions available', () => {
  const rows = parseControlSites(
    'const Field=()=> <label>Name<input /><select /><textarea /></label>',
    'src/renderer/src/Field.tsx',
  );
  expect(inspectControlAdoption(rows, [])).toEqual([]);
});

it('checks the current renderer against explicit exceptions without regenerating them', () => {
  const exceptions = JSON.parse(
    readFileSync(resolve('docs/designs/component-control-exceptions.json'), 'utf8'),
  ) as ControlException[];
  expect(inspectControlAdoption(collectControlSites(resolve('src/renderer/src')), exceptions)).toEqual([]);
});

it('rejects a button selector whose class no renderer source uses', () => {
  const path = 'src/renderer/src/styles/region.css';
  const rules = parseRulePreludes('.x button.over { color: red; } .y button.known-row:hover { }', path);
  expect(findUnknownButtonClasses(rules, 'className="known-row"')).toEqual([
    expect.objectContaining({ path, kind: 'unknown-button-class', owner: '.x button.over' }),
  ]);
});

it('checks that every button class in the current stylesheets exists in the renderer', () => {
  expect(
    findUnknownButtonClasses(
      collectRulePreludes(resolve('src/renderer/src')),
      collectRendererSourceText(resolve('src/renderer/src')),
    ),
  ).toEqual([]);
});
