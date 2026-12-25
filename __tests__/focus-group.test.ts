/**
 * Tests for the focus_group module — GroupPath utilities, the FocusGroup
 * class, and the module-level helpers (buildGroupHierarchy,
 * parseFocusGroupAttribute, findFocusGroupContainer).
 *
 * Prior to v3.1.0 these surfaces only had incidental coverage via tests
 * that exercise the wider navigation pipeline. This file exists to lock
 * in behavior of the focus-group internals directly so regressions in
 * hierarchy / boundary / enter-mode logic surface here first.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
    FocusGroup,
    GroupPath,
    buildGroupHierarchy,
    parseFocusGroupAttribute,
    findFocusGroupContainer,
} from '../core/focus_group';
import type { FocusableEntry } from '../core/state';
import {
    setupDomEnv,
    teardownDomEnv,
    createElement,
    attachElement,
    createTestState,
} from './helpers/dom_env';
import { refreshFocusables, MAX_FOCUS_GROUP_CONTAINERS } from '../utils/dom';
import { findDirectionalCandidate } from '../core/scoring';
import { directionByName } from '../core/config';

/** Build a minimal FocusableEntry around an element for member-list tests. */
function makeEntry(element: HTMLElement, index = 0, groupId: string | null = null): FocusableEntry {
    return {
        element,
        index,
        rect: null,
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        width: 0,
        height: 0,
        centerX: 0,
        centerY: 0,
        scrollKey: 'body',
        groupId,
    };
}

describe('GroupPath', () => {
    test('parent returns the substring before the last dot, or null for roots', () => {
        assert.equal(GroupPath.parent('sidebar.menu.item1'), 'sidebar.menu');
        assert.equal(GroupPath.parent('sidebar.menu'), 'sidebar');
        assert.equal(GroupPath.parent('sidebar'), null);
        assert.equal(GroupPath.parent(''), null);
    });

    test('depth counts dot-segments', () => {
        assert.equal(GroupPath.depth('sidebar'), 1);
        assert.equal(GroupPath.depth('sidebar.menu'), 2);
        assert.equal(GroupPath.depth('sidebar.menu.item1'), 3);
    });

    test('isDescendant requires a strict prefix match on a segment boundary', () => {
        assert.equal(GroupPath.isDescendant('sidebar.menu.item1', 'sidebar'), true);
        assert.equal(GroupPath.isDescendant('sidebar.menu.item1', 'sidebar.menu'), true);
        // not a descendant of itself
        assert.equal(GroupPath.isDescendant('sidebar', 'sidebar'), false);
        // partial-name match must not register as descendant
        assert.equal(GroupPath.isDescendant('sidebar-other', 'sidebar'), false);
        assert.equal(GroupPath.isDescendant('main.menu', 'sidebar'), false);
    });

    test('areSiblings checks same parent', () => {
        assert.equal(GroupPath.areSiblings('sidebar.menu', 'sidebar.footer'), true);
        assert.equal(GroupPath.areSiblings('sidebar.menu', 'sidebar.menu.item1'), false);
        // both root groups share parent === null
        assert.equal(GroupPath.areSiblings('sidebar', 'main'), true);
    });

    test('ancestors lists every parent up to root, excluding self', () => {
        assert.deepEqual(GroupPath.ancestors('sidebar.menu.item1'), ['sidebar.menu', 'sidebar']);
        assert.deepEqual(GroupPath.ancestors('sidebar.menu'), ['sidebar']);
        assert.deepEqual(GroupPath.ancestors('sidebar'), []);
    });

    test('root returns the first segment', () => {
        assert.equal(GroupPath.root('sidebar.menu.item1'), 'sidebar');
        assert.equal(GroupPath.root('sidebar'), 'sidebar');
    });

    test('leaf returns the last segment', () => {
        assert.equal(GroupPath.leaf('sidebar.menu.item1'), 'item1');
        assert.equal(GroupPath.leaf('sidebar'), 'sidebar');
    });
});

describe('FocusGroup class', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('constructor applies defaults for missing options + caches depth', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const group = new FocusGroup('sidebar.menu', el);

        assert.equal(group.id, 'sidebar.menu');
        assert.equal(group.element, el);
        assert.equal(group.options.boundary, 'exit');
        assert.equal(group.options.rememberLast, true);
        assert.equal(group.options.enterMode, 'default');
        assert.equal(group.options.priority, 0);
        assert.equal(group.options.inheritOptions, true);
        assert.equal(group.depth, 2);
        assert.equal(group.parentId, 'sidebar');
        assert.equal(group.isRoot, false);
        assert.equal(group.lastFocused, null);
        assert.deepEqual(group.members, []);
    });

    test('isRoot is true for depth-1 groups', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('sidebar', el);
        assert.equal(root.isRoot, true);
        assert.equal(root.parentId, null);
    });

    test('hostile free-form option keys cannot mutate object prototypes', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const hostileOptions = JSON.parse(
            '{"__proto__":{"polluted":true},"constructor":{"polluted":true},"boundary":"contain"}'
        ) as never;
        const group = new FocusGroup('hardened', el, hostileOptions);

        assert.equal(({} as { polluted?: unknown }).polluted, undefined);
        assert.equal(group.getEffectiveOptions().boundary, 'contain');
        assert.equal(
            Object.getPrototypeOf((group as unknown as { specifiedOptions: object }).specifiedOptions),
            null
        );
    });

    test('addMember preserves document order for reverse incremental insertion', () => {
        const containerEl = attachElement(createElement({ tagName: 'div' }));
        const firstEl = attachElement(createElement({ tagName: 'button' }));
        const secondEl = attachElement(createElement({ tagName: 'button' }));
        containerEl.appendChild(firstEl);
        containerEl.appendChild(secondEl);
        const first = makeEntry(firstEl);
        const second = makeEntry(secondEl);
        const group = new FocusGroup('ordered', containerEl);

        // Mutation-driven insertion can encounter later siblings before earlier
        // ones; membership order must still follow the document/composed tree.
        group.addMember(second);
        group.addMember(first);

        assert.deepEqual(group.members, [first, second]);
    });

    test('addMember + removeMember keep members list and groupId stamp consistent', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const group = new FocusGroup('sidebar', el);
        const a = makeEntry(createElement({ tagName: 'button' }));
        const b = makeEntry(createElement({ tagName: 'button' }));

        group.addMember(a);
        group.addMember(b);
        assert.deepEqual(group.members, [a, b]);
        assert.equal(a.groupId, 'sidebar');
        assert.equal(b.groupId, 'sidebar');

        // Idempotent
        group.addMember(a);
        assert.equal(group.members.length, 2);

        group.removeMember(a);
        assert.deepEqual(group.members, [b]);
        assert.equal(a.groupId, null, 'removed member loses groupId stamp');

        // Removing a non-member is a no-op
        const stranger = makeEntry(createElement({ tagName: 'button' }));
        stranger.groupId = 'someOther';
        group.removeMember(stranger);
        assert.equal(stranger.groupId, 'someOther');
    });

    test('removeMember clears exact lastFocused memory for removed ineligible entries', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const group = new FocusGroup('sidebar', el, { enterMode: 'last' });
        const a = makeEntry(createElement({ tagName: 'button' }));
        group.addMember(a);
        group.updateLastFocused(a);
        assert.equal(group.lastFocused, a);

        group.removeMember(a);

        assert.equal(group.lastFocused, null);
    });

    test('setParent + removeFromParent maintain bidirectional reference', () => {
        const rootEl = attachElement(createElement({ tagName: 'div' }));
        const childEl = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('sidebar', rootEl);
        const child = new FocusGroup('sidebar.menu', childEl);

        child.setParent(root);
        assert.equal(child.parent, root);
        assert.equal(root.children.get('sidebar.menu'), child);

        child.removeFromParent();
        assert.equal(child.parent, null);
        assert.equal(root.children.has('sidebar.menu'), false);

        // removeFromParent on an orphan is safe
        child.removeFromParent();
        assert.equal(child.parent, null);
    });

    test('getEffectiveOptions inherits unspecified standard options and extras from the parent', () => {
        const rootEl = attachElement(createElement({ tagName: 'div' }));
        const childEl = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('sidebar', rootEl, {
            boundary: 'contain',
            customExtra: 'fromParent',
        });
        const child = new FocusGroup('sidebar.menu', childEl, { priority: 9 });
        child.setParent(root);

        const eff = child.getEffectiveOptions();
        assert.equal(
            (eff as Record<string, unknown>).customExtra,
            'fromParent',
            'free-form extras bleed through'
        );
        assert.equal(eff.priority, 9, 'priority is never inherited — always self');
        assert.equal(eff.boundary, 'contain', 'unspecified standard fields inherit from the parent');
    });

    test('explicit child options override inherited parent options', () => {
        const rootEl = attachElement(createElement({ tagName: 'div' }));
        const childEl = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('sidebar', rootEl, { boundary: 'contain' });
        const child = new FocusGroup('sidebar.menu', childEl, { boundary: 'exit' });
        child.setParent(root);

        assert.equal(child.getEffectiveOptions().boundary, 'exit');
    });

    test('getEffectiveOptions returns own options when inheritOptions is false', () => {
        const rootEl = attachElement(createElement({ tagName: 'div' }));
        const childEl = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('sidebar', rootEl, {
            customExtra: 'fromParent',
        });
        const child = new FocusGroup('sidebar.menu', childEl, { inheritOptions: false });
        child.setParent(root);

        const eff = child.getEffectiveOptions();
        // With inheritOptions:false, even free-form extras are not inherited.
        assert.equal((eff as Record<string, unknown>).customExtra, undefined);
        assert.equal(eff.boundary, 'exit');
    });

    test('inheritOptions:false stops at that ancestor without being mistaken for a cycle', () => {
        const rootEl = attachElement(createElement({ tagName: 'div' }));
        const midEl = attachElement(createElement({ tagName: 'div' }));
        const childEl = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('a', rootEl, { customRoot: 'root-extra' });
        const middle = new FocusGroup('a.b', midEl, { inheritOptions: false, customMiddle: 'middle-extra' });
        const child = new FocusGroup('a.b.c', childEl);
        middle.setParent(root);
        child.setParent(middle);

        const eff = child.getEffectiveOptions() as Record<string, unknown>;
        assert.equal(eff.customMiddle, 'middle-extra', 'nearest non-inheriting ancestor still contributes');
    });

    test('getEffectiveOptions returns self when there is no parent', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('sidebar', el, { boundary: 'contain' });
        assert.equal(root.getEffectiveOptions().boundary, 'contain');
    });

    test('canExit / shouldWrap reflect effective boundary mode', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const exitGroup = new FocusGroup('a', el, { boundary: 'exit' });
        const containGroup = new FocusGroup('b', el, { boundary: 'contain' });
        const wrapGroup = new FocusGroup('c', el, { boundary: 'wrap' });
        const stopGroup = new FocusGroup('d', el, { boundary: 'stop' });

        assert.equal(exitGroup.canExit(), true);
        assert.equal(containGroup.canExit(), false);
        assert.equal(wrapGroup.canExit(), true, 'wrap also reports canExit (per implementation)');
        assert.equal(stopGroup.canExit(), false);

        assert.equal(exitGroup.shouldWrap(), false);
        assert.equal(wrapGroup.shouldWrap(), true);
        assert.equal(containGroup.shouldWrap(), false);
    });

    test('getPreferredEntry returns lastFocused under enterMode=last when present and attached', () => {
        const containerEl = attachElement(createElement({ tagName: 'div' }));
        const group = new FocusGroup('sidebar', containerEl, { enterMode: 'last' });
        const first = makeEntry(attachElement(createElement({ tagName: 'button' })));
        const second = makeEntry(attachElement(createElement({ tagName: 'button' })));
        group.addMember(first);
        group.addMember(second);

        group.updateLastFocused(second);
        assert.equal(group.getPreferredEntry(), second);
    });

    test('getPreferredEntry falls back to first member under enterMode=first / default', () => {
        const containerEl = attachElement(createElement({ tagName: 'div' }));
        const firstMode = new FocusGroup('a', containerEl, { enterMode: 'first' });
        const defaultMode = new FocusGroup('b', containerEl, { enterMode: 'default' });
        const a = makeEntry(attachElement(createElement({ tagName: 'button' })));
        const b = makeEntry(attachElement(createElement({ tagName: 'button' })));
        firstMode.addMember(a);
        firstMode.addMember(b);
        defaultMode.addMember(a);
        defaultMode.addMember(b);

        assert.equal(firstMode.getPreferredEntry(), a);
        assert.equal(defaultMode.getPreferredEntry(), a);
    });

    test('updateLastFocused walks ancestors and stamps lastFocused on each', () => {
        const rootEl = attachElement(createElement({ tagName: 'div' }));
        const childEl = attachElement(createElement({ tagName: 'div' }));
        rootEl.appendChild(childEl);
        const focusEl = attachElement(createElement({ tagName: 'button' }));
        childEl.appendChild(focusEl);

        const root = new FocusGroup('sidebar', rootEl);
        const child = new FocusGroup('sidebar.menu', childEl);
        child.setParent(root);

        const focusEntry = makeEntry(focusEl);
        const childMemberEntry = makeEntry(childEl);
        root.addMember(childMemberEntry);
        child.addMember(focusEntry);

        child.updateLastFocused(focusEntry);
        assert.equal(child.lastFocused, focusEntry);
        // root.lastFocused stamped to the ancestor's own member (childMemberEntry,
        // which contains focusEl).
        assert.equal(root.lastFocused, childMemberEntry);
    });

    test('getAllDescendants traverses recursively', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('a', el);
        const child = new FocusGroup('a.b', el);
        const grandchild = new FocusGroup('a.b.c', el);
        child.setParent(root);
        grandchild.setParent(child);

        assert.deepEqual(root.getAllDescendants(), [child, grandchild]);
        assert.deepEqual(child.getAllDescendants(), [grandchild]);
        assert.deepEqual(grandchild.getAllDescendants(), []);
    });

    test('getAllMembers collects own + descendant members', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('a', el);
        const child = new FocusGroup('a.b', el);
        child.setParent(root);

        const rootMember = makeEntry(createElement({ tagName: 'button' }));
        const childMember = makeEntry(createElement({ tagName: 'button' }));
        root.addMember(rootMember);
        child.addMember(childMember);

        assert.deepEqual(root.getAllMembers(), [rootMember, childMember]);
    });

    test('findChild resolves by relative path under its own id', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const root = new FocusGroup('sidebar', el);
        const child = new FocusGroup('sidebar.menu', el);
        child.setParent(root);

        assert.equal(root.findChild('menu'), child);
        assert.equal(root.findChild('does.not.exist'), null);
    });
});

describe('buildGroupHierarchy', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('wires every parent/child relationship from a flat map of groups', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const groups: Record<string, FocusGroup> = {
            sidebar: new FocusGroup('sidebar', el),
            'sidebar.menu': new FocusGroup('sidebar.menu', el),
            'sidebar.menu.item1': new FocusGroup('sidebar.menu.item1', el),
            'sidebar.footer': new FocusGroup('sidebar.footer', el),
        };

        buildGroupHierarchy(groups);

        assert.equal(groups['sidebar.menu']!.parent, groups.sidebar);
        assert.equal(groups['sidebar.menu.item1']!.parent, groups['sidebar.menu']);
        assert.equal(groups['sidebar.footer']!.parent, groups.sidebar);
        assert.equal(groups.sidebar!.parent, null);
    });

    test('orphans without a parent in the map stay parent-less', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const groups: Record<string, FocusGroup> = {
            'orphan.deep': new FocusGroup('orphan.deep', el),
        };
        buildGroupHierarchy(groups);
        assert.equal(groups['orphan.deep']!.parent, null);
    });
});

describe('parseFocusGroupAttribute', () => {
    test('returns null for null or empty input', () => {
        assert.equal(parseFocusGroupAttribute(null), null);
        assert.equal(parseFocusGroupAttribute(''), null);
    });

    test('parses bare id with no options', () => {
        const result = parseFocusGroupAttribute('sidebar');
        assert.equal(result?.id, 'sidebar');
        assert.deepEqual(result?.options, {});
    });

    test('parses id + options, mapping attribute names to internal options', () => {
        const result = parseFocusGroupAttribute(
            'sidebar;boundary=contain;remember=false;enter=last;inheritOptions=false'
        );
        assert.equal(result?.id, 'sidebar');
        assert.equal(result?.options.boundary, 'contain');
        assert.equal(result?.options.rememberLast, false);
        assert.equal(result?.options.enterMode, 'last');
        assert.equal(result?.options.inheritOptions, false);
    });

    test('parseFocusGroupAttribute accepts documented enterMode spelling', () => {
        const result = parseFocusGroupAttribute('sidebar;boundary=contain;enterMode=last;remember=true');
        assert.equal(result?.options.enterMode, 'last');
        assert.equal(result?.options.rememberLast, true);
    });

    test('coerces "true" / "false" strings to booleans', () => {
        const result = parseFocusGroupAttribute('sidebar;remember=true');
        assert.equal(result?.options.rememberLast, true);
    });

    test('ignores unrecognized option keys', () => {
        const result = parseFocusGroupAttribute('sidebar;totally-fake=42');
        assert.deepEqual(result?.options, {});
    });
});

describe('focus-group hostile-input hardening', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('constructor falls back to defaults for invalid enum options', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const group = new FocusGroup('g', el, {
            boundary: 'escape' as never,
            enterMode: 'random' as never,
        });
        assert.equal(group.options.boundary, 'exit');
        assert.equal(group.options.enterMode, 'default');
    });

    test('deeply dotted group ids are bounded', () => {
        const id = Array.from({ length: 40 }, (_, i) => `g${i}`).join('.');
        const result = parseFocusGroupAttribute(id);
        assert.equal(result, null, 'ids beyond the depth cap are rejected');
    });

    test('oversized id segments are rejected', () => {
        const result = parseFocusGroupAttribute('x'.repeat(200));
        assert.equal(result, null);
    });

    test('invalid serialized enum options are omitted rather than smuggled into groups', () => {
        const result = parseFocusGroupAttribute('sidebar;boundary=escape;enter=random;remember=true');
        assert.equal(result?.options.boundary, undefined);
        assert.equal(result?.options.enterMode, undefined);
        assert.equal(result?.options.rememberLast, true);
    });

    test('cyclic ancestry cannot hang updateLastFocused or descendant traversal', () => {
        const el = attachElement(createElement({ tagName: 'div' }));
        const a = new FocusGroup('a', el);
        const b = new FocusGroup('a.b', el);
        b.setParent(a);
        // Simulate corrupt persisted/cross-frame object state by forming a cycle.
        (a as unknown as { parent: FocusGroup | null }).parent = b;

        const entry = makeEntry(attachElement(createElement({ tagName: 'button' })));
        assert.doesNotThrow(() => b.updateLastFocused(entry));
        assert.doesNotThrow(() => a.getAllDescendants());
    });

    test('findFocusGroupContainer resolves containers within the insertion walk cap', () => {
        const top = createElement({ tagName: 'div' });
        top.setAttribute('data-focus-group', 'high-up');
        document.body.appendChild(top);
        let parent = top;
        for (let i = 0; i < 80; i++) {
            const child = createElement({ tagName: 'div' });
            parent.appendChild(child);
            parent = child;
        }
        const leaf = createElement({ tagName: 'button' });
        parent.appendChild(leaf);
        assert.equal(
            findFocusGroupContainer(leaf),
            top,
            'legitimately deep component trees keep their group on the insertion path'
        );
    });

    test('findFocusGroupContainer does not scan an unbounded ancestor chain', () => {
        const top = createElement({ tagName: 'div' });
        top.setAttribute('data-focus-group', 'too-high');
        document.body.appendChild(top);
        let parent = top;
        for (let i = 0; i < 300; i++) {
            const child = createElement({ tagName: 'div' });
            parent.appendChild(child);
            parent = child;
        }
        const leaf = createElement({ tagName: 'button' });
        parent.appendChild(leaf);
        assert.equal(
            findFocusGroupContainer(leaf),
            null,
            'ancestors beyond the bounded insertion walk are not trusted'
        );
    });

    test('scan-time membership resolution is exact beyond the old walk-up cap', () => {
        // Regression test for the focus-group ancestor-cap fail-open: members
        // nested deeper than the old fixed walk-up cap (64) must keep
        // boundary/enter semantics because the scan resolves membership
        // top-down. Depth 100 stays within the aria-hidden visibility cap
        // (128) that bounds focusable eligibility itself.
        const top = attachElement(createElement({ tagName: 'div', rect: { width: 400, height: 400 } }));
        top.setAttribute('data-focus-group', 'deep');
        let parent = top;
        for (let i = 0; i < 100; i++) {
            const child = createElement({ tagName: 'div', rect: { width: 400, height: 400 } });
            parent.appendChild(child);
            parent = child;
        }
        const leaf = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        parent.appendChild(leaf);

        const state = createTestState();
        refreshFocusables(state);

        const group = state.focusGroups['deep'];
        assert.ok(group, 'container is registered');
        const entry = state.focusables.find((e) => e.element === leaf);
        assert.ok(entry, 'leaf is focusable');
        assert.equal(entry.groupId, 'deep', 'member nested past the old 64 cap keeps its group');
    });

    test('scan-time membership picks the innermost nested container', () => {
        const outer = attachElement(createElement({ tagName: 'div', rect: { width: 400, height: 400 } }));
        outer.setAttribute('data-focus-group', 'outer');
        const inner = createElement({ tagName: 'div', rect: { width: 300, height: 300 } });
        inner.setAttribute('data-focus-group', 'inner');
        outer.appendChild(inner);
        const innerBtn = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        inner.appendChild(innerBtn);
        const outerBtn = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        outer.appendChild(outerBtn);
        // Sibling-after-close case: a button in a LATER subtree of outer, after
        // inner's subtree has fully closed, must not inherit inner.
        const later = createElement({ tagName: 'div', rect: { width: 200, height: 200 } });
        outer.appendChild(later);
        const laterBtn = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        later.appendChild(laterBtn);

        const state = createTestState();
        refreshFocusables(state);

        const entryOf = (el: HTMLElement) => state.focusables.find((e) => e.element === el);
        assert.equal(entryOf(innerBtn)?.groupId, 'inner');
        assert.equal(entryOf(outerBtn)?.groupId, 'outer');
        assert.equal(
            entryOf(laterBtn)?.groupId,
            'outer',
            'closed inner container does not leak into later siblings'
        );
    });

    test('members of containers beyond the instantiation cap cannot bypass it', () => {
        for (let i = 0; i < MAX_FOCUS_GROUP_CONTAINERS + 8; i++) {
            const container = attachElement(
                createElement({ tagName: 'div', rect: { width: 100, height: 100 } })
            );
            container.setAttribute('data-focus-group', `group-${i}`);
            const btn = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
            container.appendChild(btn);
        }
        const state = createTestState();
        refreshFocusables(state);
        assert.equal(
            Object.keys(state.focusGroups).length,
            MAX_FOCUS_GROUP_CONTAINERS,
            'member-driven instantiation is capped the same as collection-driven registration'
        );
    });

    test('caps instantiated focus-group containers on hostile pages', () => {
        for (let i = 0; i < MAX_FOCUS_GROUP_CONTAINERS + 8; i++) {
            const container = attachElement(createElement({ tagName: 'div' }));
            container.setAttribute('data-focus-group', `group-${i}`);
        }
        const state = createTestState();
        refreshFocusables(state);
        assert.equal(Object.keys(state.focusGroups).length, MAX_FOCUS_GROUP_CONTAINERS);
    });

    test('refreshFocusables wires nested data-focus-group containers into a hierarchy', () => {
        const rootEl = attachElement(
            createElement({ tagName: 'section', rect: { width: 400, height: 400 } })
        );
        rootEl.setAttribute('data-focus-group', 'sidebar');
        const childEl = createElement({ tagName: 'div', rect: { width: 300, height: 300 } });
        childEl.setAttribute('data-focus-group', 'sidebar.menu');
        rootEl.appendChild(childEl);
        const button = createElement({ tagName: 'button', tabindex: '0', rect: { width: 80, height: 30 } });
        childEl.appendChild(button);

        const state = createTestState();
        refreshFocusables(state);

        const root = state.focusGroups['sidebar'];
        const child = state.focusGroups['sidebar.menu'];
        assert.ok(root);
        assert.ok(child);
        assert.equal(child.parent, root);
        assert.equal(root.children.get('sidebar.menu'), child);
    });
});

describe('findFocusGroupContainer', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('walks ancestors and returns the nearest [data-focus-group] element', () => {
        const outer = attachElement(createElement({ tagName: 'section' }));
        outer.setAttribute('data-focus-group', 'outer');
        const middle = createElement({ tagName: 'div' });
        outer.appendChild(middle);
        const inner = createElement({ tagName: 'button' });
        middle.appendChild(inner);

        assert.equal(findFocusGroupContainer(inner), outer);
    });

    test('returns null if no ancestor has the attribute', () => {
        const isolated = attachElement(createElement({ tagName: 'div' }));
        assert.equal(findFocusGroupContainer(isolated), null);
    });

    test('prefers the closest match when groups are nested', () => {
        const outer = attachElement(createElement({ tagName: 'section' }));
        outer.setAttribute('data-focus-group', 'outer');
        const inner = createElement({ tagName: 'div' });
        inner.setAttribute('data-focus-group', 'inner');
        outer.appendChild(inner);
        const leaf = createElement({ tagName: 'button' });
        inner.appendChild(leaf);

        assert.equal(findFocusGroupContainer(leaf), inner);
    });
});

describe('focusGroups.enabled config', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('enabled=false disables data-focus-group discovery and membership', () => {
        const container = attachElement(
            createElement({ tagName: 'div', attrs: { 'data-focus-group': 'sidebar;boundary=contain' } })
        );
        const button = createElement({ tagName: 'button', rect: { width: 80, height: 30 } });
        container.appendChild(button);
        const state = createTestState([], {}, { focusGroups: { enabled: false } });

        refreshFocusables(state);

        assert.equal(state.focusableElements.length, 1, 'focusable itself is still discovered');
        assert.equal(state.focusables[0]!.groupId, null);
        assert.equal(Object.keys(state.focusGroups).length, 0);
    });

    test('default test config enables data-focus-group discovery', () => {
        const container = attachElement(
            createElement({ tagName: 'div', attrs: { 'data-focus-group': 'sidebar;boundary=contain' } })
        );
        const button = createElement({ tagName: 'button', rect: { width: 80, height: 30 } });
        container.appendChild(button);
        const state = createTestState([]);

        refreshFocusables(state);

        assert.equal(state.focusables[0]!.groupId, 'sidebar');
        assert.ok(state.focusGroups.sidebar);
    });
});

describe('focus-group scoring integration', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('boundary=contain permits nested child-group members but blocks elements outside the DOM container', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div', id: 'group-container' }));
        const nestedContainer = createElement({ tagName: 'div', id: 'nested-group' });
        groupContainer.appendChild(nestedContainer);

        const current = createElement({
            tagName: 'button',
            id: 'direct-member',
            rect: { x: 100, y: 100, width: 80, height: 30 },
        });
        const nested = createElement({
            tagName: 'button',
            id: 'nested-member',
            rect: { x: 300, y: 100, width: 80, height: 30 },
        });
        const outside = attachElement(
            createElement({
                tagName: 'button',
                id: 'outside-member',
                rect: { x: 500, y: 100, width: 80, height: 30 },
            })
        );
        groupContainer.appendChild(current);
        nestedContainer.appendChild(nested);

        const state = createTestState([current, nested, outside]);
        state.currentIndex = 0;
        const parent = new FocusGroup('sidebar', groupContainer, { boundary: 'contain' });
        state.focusGroups = Object.create(null) as Record<string, FocusGroup>;
        state.focusGroups.sidebar = parent;
        state.focusables[0]!.groupId = 'sidebar';
        state.focusables[1]!.groupId = 'sidebar.menu';

        assert.equal(
            findDirectionalCandidate(0, directionByName.right, state)?.data.element,
            nested,
            'nested descendant is inside the containment DOM boundary even though its nearest group id differs'
        );

        state.focusables = [state.focusables[0]!, state.focusables[2]!];
        state.focusableElements = [current, outside];

        assert.equal(
            findDirectionalCandidate(0, directionByName.right, state),
            null,
            'element outside the group container remains blocked'
        );
    });

    test('outer boundary=contain keeps its outer DOM scope for nested child-group members', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div' }));
        const childContainer = createElement({ tagName: 'div' });
        groupContainer.appendChild(childContainer);

        const childMember = createElement({
            tagName: 'button',
            rect: { x: 100, y: 100, width: 80, height: 30 },
        });
        const parentMember = createElement({
            tagName: 'button',
            rect: { x: 300, y: 100, width: 80, height: 30 },
        });
        const outside = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 500, y: 100, width: 80, height: 30 },
            })
        );
        childContainer.appendChild(childMember);
        groupContainer.appendChild(parentMember);

        const state = createTestState([childMember, parentMember, outside]);
        state.focusGroups = Object.create(null) as Record<string, FocusGroup>;
        const parent = new FocusGroup('sidebar', groupContainer, { boundary: 'contain' });
        const child = new FocusGroup('sidebar.menu', childContainer);
        child.setParent(parent);
        state.focusGroups.sidebar = parent;
        state.focusGroups['sidebar.menu'] = child;
        state.focusables[0]!.groupId = 'sidebar.menu';
        state.focusables[1]!.groupId = 'sidebar';

        assert.equal(
            findDirectionalCandidate(0, directionByName.right, state)?.data.element,
            parentMember,
            'child member may move within the outer containment container'
        );

        state.focusables = [state.focusables[0]!, state.focusables[2]!];
        state.focusableElements = [childMember, outside];
        assert.equal(
            findDirectionalCandidate(0, directionByName.right, state),
            null,
            'the same outer containment still blocks content outside the parent container'
        );
    });

    test('boundary=stop also confines ordinary navigation inside the DOM container', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div' }));
        const current = createElement({
            tagName: 'button',
            rect: { x: 100, y: 100, width: 80, height: 30 },
        });
        const outside = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 300, y: 100, width: 80, height: 30 },
            })
        );
        groupContainer.appendChild(current);

        const state = createTestState([current, outside]);
        state.focusGroups = Object.create(null) as Record<string, FocusGroup>;
        state.focusGroups.sidebar = new FocusGroup('sidebar', groupContainer, { boundary: 'stop' });
        state.focusables[0]!.groupId = 'sidebar';

        assert.equal(findDirectionalCandidate(0, directionByName.right, state), null);
    });

    test('boundary=wrap stays inside the group even when global wrapping is disabled', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div' }));
        const left = createElement({
            tagName: 'button',
            id: 'group-left',
            rect: { x: 100, y: 100, width: 80, height: 30 },
        });
        const right = createElement({
            tagName: 'button',
            id: 'group-right',
            rect: { x: 300, y: 100, width: 80, height: 30 },
        });
        const outside = attachElement(
            createElement({
                tagName: 'button',
                id: 'outside',
                rect: { x: 420, y: 100, width: 80, height: 30 },
            })
        );
        groupContainer.appendChild(left);
        groupContainer.appendChild(right);

        const state = createTestState([left, right, outside], {}, { wrapNavigation: false });
        state.focusGroups = Object.create(null) as Record<string, FocusGroup>;
        state.focusGroups.sidebar = new FocusGroup('sidebar', groupContainer, { boundary: 'wrap' });
        state.focusables[0]!.groupId = 'sidebar';
        state.focusables[1]!.groupId = 'sidebar';

        const candidate = findDirectionalCandidate(1, directionByName.right, state);
        assert.equal(candidate?.data.element, left, 'wrap fallback must choose the opposite in-group edge');
        assert.equal(candidate?.passIndex, -1);
    });

    test('global wrapNavigation cannot escape boundary=contain', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div' }));
        const left = createElement({
            tagName: 'button',
            rect: { x: 100, y: 100, width: 80, height: 30 },
        });
        const right = createElement({
            tagName: 'button',
            rect: { x: 300, y: 100, width: 80, height: 30 },
        });
        const outside = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 500, y: 100, width: 80, height: 30 },
            })
        );
        groupContainer.appendChild(left);
        groupContainer.appendChild(right);

        const state = createTestState([left, right, outside], {}, { wrapNavigation: true });
        state.focusGroups = Object.create(null) as Record<string, FocusGroup>;
        state.focusGroups.sidebar = new FocusGroup('sidebar', groupContainer, { boundary: 'contain' });
        state.focusables[0]!.groupId = 'sidebar';
        state.focusables[1]!.groupId = 'sidebar';

        assert.equal(findDirectionalCandidate(1, directionByName.right, state), null);
    });

    test('enterMode=first constrains group entry to the first scanned member', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div' }));
        const outside = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 0, y: 100, width: 80, height: 30 },
            })
        );
        const first = createElement({
            tagName: 'button',
            rect: { x: 260, y: 100, width: 80, height: 30 },
        });
        const nearerSecond = createElement({
            tagName: 'button',
            rect: { x: 140, y: 100, width: 80, height: 30 },
        });
        // Scan/member order is document order, not visual order.
        groupContainer.appendChild(first);
        groupContainer.appendChild(nearerSecond);

        const state = createTestState([outside, first, nearerSecond]);
        state.focusGroups = Object.create(null) as Record<string, FocusGroup>;
        const group = new FocusGroup('sidebar', groupContainer, { enterMode: 'first' });
        state.focusGroups.sidebar = group;
        group.addMember(state.focusables[1]!);
        group.addMember(state.focusables[2]!);

        assert.equal(findDirectionalCandidate(0, directionByName.right, state)?.data.element, first);
    });

    test('enterMode=last uses the remembered member and falls back to first without memory', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div' }));
        const outside = attachElement(
            createElement({
                tagName: 'button',
                rect: { x: 0, y: 100, width: 80, height: 30 },
            })
        );
        const first = createElement({
            tagName: 'button',
            rect: { x: 260, y: 100, width: 80, height: 30 },
        });
        const second = createElement({
            tagName: 'button',
            rect: { x: 140, y: 100, width: 80, height: 30 },
        });
        groupContainer.appendChild(first);
        groupContainer.appendChild(second);

        const state = createTestState([outside, first, second]);
        state.focusGroups = Object.create(null) as Record<string, FocusGroup>;
        const group = new FocusGroup('sidebar', groupContainer, { enterMode: 'last' });
        state.focusGroups.sidebar = group;
        group.addMember(state.focusables[1]!);
        group.addMember(state.focusables[2]!);

        assert.equal(
            findDirectionalCandidate(0, directionByName.right, state)?.data.element,
            first,
            'no memory falls back to the first member'
        );

        group.updateLastFocused(state.focusables[2]!);
        assert.equal(
            findDirectionalCandidate(0, directionByName.right, state)?.data.element,
            second,
            'valid memory wins over document order and geometric proximity'
        );
    });

    test('remember=false disables enterMode=last memory for that group', () => {
        const groupContainer = attachElement(createElement({ tagName: 'div' }));
        const first = createElement({ tagName: 'button' });
        const second = createElement({ tagName: 'button' });
        groupContainer.appendChild(first);
        groupContainer.appendChild(second);

        const state = createTestState([first, second]);
        const group = new FocusGroup('sidebar', groupContainer, { enterMode: 'last', rememberLast: false });
        group.addMember(state.focusables[0]!);
        group.addMember(state.focusables[1]!);

        group.updateLastFocused(state.focusables[1]!);
        assert.equal(group.lastFocused, null, 'remember=false must not retain memory');
        assert.equal(
            group.getPreferredEntry()?.element,
            first,
            'enterMode=last falls back to first without memory'
        );
    });
});

describe('R3 axis-scoped containment', () => {
    beforeEach(() => setupDomEnv());
    afterEach(() => teardownDomEnv());

    test('boundary=contain-x confines horizontal but leaves vertical free', async () => {
        const { FocusGroup, findBoundaryScopedGroup, boundaryModesForAxis } =
            await import('../core/focus_group');
        const group = new FocusGroup('rail', document.createElement('div'), { boundary: 'contain-x' });
        // horizontal axis: the scope is found — movement confined
        const scopeX = findBoundaryScopedGroup(group, boundaryModesForAxis('x', false));
        assert.equal(scopeX, group, 'x-axis movement sees the boundary');
        // vertical axis: the scope is not a boundary at all
        const scopeY = findBoundaryScopedGroup(group, boundaryModesForAxis('y', false));
        assert.equal(scopeY, null, 'y-axis movement escapes freely');
        // canExit mirrors the same axis semantics
        assert.equal(group.canExit('y'), true, 'vertical exit is free');
        assert.equal(group.canExit('x'), false, 'horizontal exit is contained');
        // legacy no-axis callers treat any containment as a boundary
        assert.equal(group.canExit(), false);
    });

    test('boundary=contain-y is the inverse; contain stays direction-agnostic', async () => {
        const { FocusGroup, findBoundaryScopedGroup, boundaryModesForAxis } =
            await import('../core/focus_group');
        const vgroup = new FocusGroup('vlist', document.createElement('div'), { boundary: 'contain-y' });
        assert.equal(findBoundaryScopedGroup(vgroup, boundaryModesForAxis('y', false)), vgroup);
        assert.equal(findBoundaryScopedGroup(vgroup, boundaryModesForAxis('x', false)), null);

        const full = new FocusGroup('full', document.createElement('div'), { boundary: 'contain' });
        assert.equal(findBoundaryScopedGroup(full, boundaryModesForAxis('x', false)), full);
        assert.equal(findBoundaryScopedGroup(full, boundaryModesForAxis('y', false)), full);
    });

    test('P0 regression: attribute parser accepts contain-x/contain-y — the canonical rail markup', () => {
        // Review round: parseFocusGroupAttribute silently dropped the axis-scoped
        // modes, degrading data-focus-group="rail-1; boundary=contain-x;enterMode=last"
        // to boundary=exit — R3 was dead from declarative markup while direct-
        // constructor tests passed. This is the wiring test that was missing.
        const parsed = parseFocusGroupAttribute('rail-1; boundary=contain-x;enterMode=last');
        assert.ok(parsed, 'canonical markup parses');
        assert.equal(parsed!.options.boundary, 'contain-x', 'contain-x survives the attribute path');
        assert.equal(parsed!.options.enterMode, 'last');

        const parsedY = parseFocusGroupAttribute('vlist; boundary=contain-y');
        assert.equal(parsedY!.options.boundary, 'contain-y', 'contain-y survives the attribute path');

        // invalid values still degrade rather than casting through
        const bad = parseFocusGroupAttribute('rail; boundary=contain-z');
        assert.equal(bad!.options.boundary, undefined, 'invalid boundary is dropped, not cast');
    });

    test('wiring integration: contain-x blocks horizontal escape but vertical navigation succeeds through scoring', () => {
        // The primitive tests pin findBoundaryScopedGroup/canExit; this one
        // proves the consumption wiring in findDirectionalCandidate actually
        // scopes candidates per-axis (review-demanded).
        const railContainer = attachElement(createElement({ tagName: 'div' }));
        const m1 = createElement({ tagName: 'button', rect: { x: 100, y: 100, width: 80, height: 30 } });
        const m2 = createElement({ tagName: 'button', rect: { x: 200, y: 100, width: 80, height: 30 } });
        railContainer.appendChild(m1);
        railContainer.appendChild(m2);
        // escape targets OUTSIDE the rail container: horizontal and vertical
        const rightOut = attachElement(
            createElement({ tagName: 'button', rect: { x: 400, y: 100, width: 80, height: 30 } })
        );
        const belowOut = attachElement(
            createElement({ tagName: 'button', rect: { x: 100, y: 300, width: 80, height: 30 } })
        );

        const state = createTestState([m1, m2, rightOut, belowOut]);
        state.focusGroups = Object.create(null) as Record<string, FocusGroup>;
        const rail = new FocusGroup('rail', railContainer, { boundary: 'contain-x' });
        state.focusGroups.rail = rail;
        state.focusables[0]!.groupId = 'rail';
        state.focusables[1]!.groupId = 'rail';

        // horizontal inside the rail still works
        assert.equal(
            findDirectionalCandidate(0, directionByName.right, state)?.data.element,
            m2,
            'horizontal movement inside the rail is unaffected'
        );
        // horizontal escape beyond the rail end is blocked by containment
        state.currentIndex = 1;
        const blockedRight = findDirectionalCandidate(1, directionByName.right, state);
        assert.notEqual(
            blockedRight?.data.element,
            rightOut,
            'horizontal escape to outside the rail container is confined'
        );
        // vertical escape from inside the rail succeeds — the axis contract
        assert.equal(
            findDirectionalCandidate(0, directionByName.down, state)?.data.element,
            belowOut,
            'vertical movement exits freely under contain-x'
        );

        // inverse check: contain-y must block the vertical escape instead
        rail.options.boundary = 'contain-y';
        const blockedDown = findDirectionalCandidate(0, directionByName.down, state);
        assert.notEqual(
            blockedDown?.data.element,
            belowOut,
            'vertical escape is confined under contain-y (control for axis correctness)'
        );
    });

    test('invalid boundary values still degrade to exit', async () => {
        const { FocusGroup } = await import('../core/focus_group');
        const group = new FocusGroup('bad', document.createElement('div'), {
            boundary: 'contain-z' as never,
        });
        assert.equal(group.options.boundary, 'exit');
    });
});
