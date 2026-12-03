// The reading order behind a guide's previous / next links and its related list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { guideNeighbours, relatedGuides, sortGuides } from '../../src/utils/guideOrder.mjs';

const guide = (id, category, order) => ({ id, data: { category, order } });
const CATEGORIES = ['getting-started', 'hardware', 'network'];
const GUIDES = sortGuides(
  [
    guide('channels', 'network', 0),
    guide('settings', 'getting-started', 5),
    guide('antennas', 'hardware', 0),
    guide('what-is-it', 'getting-started', 1),
    guide('join', 'getting-started', 4),
    guide('pick-a-radio', 'getting-started', 2),
    guide('flash', 'getting-started', 3),
    guide('solar', 'hardware', 1),
  ],
  CATEGORIES
);
const ids = (guides) => guides.map((entry) => entry.id);

test('should order guides by category as the taxonomy lists them, then by their order', () => {
  assert.deepEqual(ids(GUIDES), ['what-is-it', 'pick-a-radio', 'flash', 'join', 'settings', 'antennas', 'solar', 'channels']);
});

test('should put a guide in an unlisted category last, and break ties by id', () => {
  const sorted = sortGuides([guide('b', 'other', 0), guide('z', 'network', 1), guide('a', 'network', 1)], CATEGORIES);
  assert.deepEqual(ids(sorted), ['a', 'z', 'b']);
});

test('should lead from each step to the next one', () => {
  const { previous, next } = guideNeighbours(GUIDES, 'flash');
  assert.equal(previous.id, 'pick-a-radio');
  assert.equal(next.id, 'join');
});

test('should carry on into the next category after the last step', () => {
  assert.equal(guideNeighbours(GUIDES, 'settings').next.id, 'antennas');
  assert.equal(guideNeighbours(GUIDES, 'antennas').previous.id, 'settings');
});

test('should have nothing before the first guide or after the last', () => {
  assert.equal(guideNeighbours(GUIDES, 'what-is-it').previous, undefined);
  assert.equal(guideNeighbours(GUIDES, 'channels').next, undefined);
  assert.deepEqual(guideNeighbours(GUIDES, 'missing'), { previous: undefined, next: undefined });
});

test('should relate guides from the same category, later ones first, without the previous and next', () => {
  assert.deepEqual(ids(relatedGuides(GUIDES, 'what-is-it')), ['flash', 'join', 'settings']);
  assert.deepEqual(ids(relatedGuides(GUIDES, 'join')), ['what-is-it', 'pick-a-radio']);
  // Its only neighbour in the category is already the next link.
  assert.deepEqual(ids(relatedGuides(GUIDES, 'antennas')), []);
  assert.deepEqual(ids(relatedGuides(GUIDES, 'what-is-it', 1)), ['flash']);
});
