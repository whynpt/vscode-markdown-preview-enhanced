/* In-preview find widget for Markdown Preview Enhanced.
 * Inlined into the webview <head> by the extension host.
 * Provides Cmd/Ctrl+F text search with next/prev jump and highlight.
 */
(function () {
  'use strict';

  var g =
    typeof globalThis !== 'undefined'
      ? globalThis
      : typeof window !== 'undefined'
        ? window
        : this;

  if (g.__mpeFindWidgetInitialized) {
    return;
  }
  g.__mpeFindWidgetInitialized = true;

  // Defer until DOM is ready; the React preview content is rendered
  // asynchronously, so wait for body.
  function boot() {
    if (!document.body) {
      return setTimeout(boot, 50);
    }
    setup();
  }

  var widget = null;
  var input = null;
  var countEl = null;
  var matches = []; // Array<{node: Text, offset: number, length: number}>
  var currentIndex = -1;
  var lastQuery = '';

  function setup() {
    widget = document.createElement('div');
    widget.className = 'mpe-find-widget';
    widget.setAttribute('role', 'dialog');
    widget.setAttribute('aria-label', 'Find in preview');
    widget.innerHTML =
      '<input type="text" placeholder="Find" aria-label="Find" />' +
      '<span class="mpe-find-count" aria-live="polite"></span>' +
      '<button type="button" title="Previous (Shift+Enter)" aria-label="Previous match">&#x25B2;</button>' +
      '<button type="button" title="Next (Enter)" aria-label="Next match">&#x25BC;</button>' +
      '<button type="button" title="Close (Esc)" aria-label="Close find widget">&#x2715;</button>';

    // Append to documentElement (html) instead of body so React re-rendering
    // the body does not wipe out our widget.
    document.documentElement.appendChild(widget);

    input = widget.querySelector('input');
    countEl = widget.querySelector('.mpe-find-count');
    var buttons = widget.querySelectorAll('button');
    var prevBtn = buttons[0];
    var nextBtn = buttons[1];
    var closeBtn = buttons[2];

    input.addEventListener('input', onInput);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey) {
          goTo(currentIndex - 1);
        } else {
          goTo(currentIndex + 1);
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        hide();
      }
    });
    prevBtn.addEventListener('click', function () {
      goTo(currentIndex - 1);
    });
    nextBtn.addEventListener('click', function () {
      goTo(currentIndex + 1);
    });
    closeBtn.addEventListener('click', hide);

    // Global hotkey: Cmd/Ctrl+F toggles; Esc closes.
    document.addEventListener(
      'keydown',
      function (e) {
        var mod = e.metaKey || e.ctrlKey;
        if (mod && (e.key === 'f' || e.key === 'F')) {
          e.preventDefault();
          e.stopPropagation();
          show();
        } else if (e.key === 'Escape' && isVisible()) {
          e.preventDefault();
          hide();
        }
      },
      true,
    );
  }

  function isVisible() {
    return widget && widget.classList.contains('mpe-find-widget-visible');
  }

  // Listen for messages from the extension host (e.g. command palette trigger).
  g.addEventListener('message', function (event) {
    var data = event.data;
    if (data && data.command === 'showFindWidget') {
      show();
    }
  });

  function show() {
    if (!widget) {
      return;
    }
    widget.classList.add('mpe-find-widget-visible');
    input.focus();
    input.select();
  }

  function hide() {
    if (!widget) {
      return;
    }
    widget.classList.remove('mpe-find-widget-visible');
    clearHighlights();
    input.value = '';
    lastQuery = '';
    updateCount();
    // Return focus to the preview so keyboard scrolling works.
    var container = getContainer();
    if (container) {
      container.focus();
    }
  }

  function onInput() {
    var q = input.value;
    if (q === lastQuery) {
      return;
    }
    lastQuery = q;
    clearHighlights();
    matches = [];
    currentIndex = -1;
    if (q) {
      search(q);
    }
    updateCount();
    if (matches.length > 0) {
      goTo(0);
    }
  }

  function getContainer() {
    // crossnote renders into .preview-container; fall back to body.
    return (
      document.querySelector('.preview-container') ||
      document.querySelector('[data-preview-container]') ||
      document.body
    );
  }

  /**
   * Walk all text nodes under the container and collect matches for `query`.
   * Case-insensitive substring match. Skips <script>, <style>, and already-
   * highlighted <mark> nodes.
   */
  function search(query) {
    var qlower = query.toLowerCase();
    var qlen = query.length;
    var root = getContainer();
    if (!root || !qlen) {
      return;
    }

    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (node) {
        var parent = node.parentNode;
        if (!parent) {
          return NodeFilter.FILTER_REJECT;
        }
        var tag = parent.nodeName;
        if (
          tag === 'SCRIPT' ||
          tag === 'STYLE' ||
          tag === 'MARK' ||
          tag === 'NOSCRIPT'
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        if (!node.nodeValue || !node.nodeValue.trim()) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    var nodes = [];
    var n;
    while ((n = walker.nextNode())) {
      nodes.push(n);
    }

    for (var i = 0; i < nodes.length; i++) {
      var textNode = nodes[i];
      var text = textNode.nodeValue;
      var lower = text.toLowerCase();
      var from = 0;
      var idx;
      while ((idx = lower.indexOf(qlower, from)) !== -1) {
        matches.push({
          node: textNode,
          offset: idx,
          length: qlen,
        });
        from = idx + qlen;
      }
    }

    applyHighlights();
  }

  /**
   * Wrap every match in a <mark class="mpe-find-match">. We do this by
   * splitting the text node around the match range. To avoid disturbing the
   * DOM while the TreeWalker was running, we collected match descriptors
   * first and apply splits now.
   */
  function applyHighlights() {
    // Process from the end of each text node backwards so earlier offsets
    // remain valid after a split. Group matches by their text node.
    var byNode = new Map();
    for (var i = 0; i < matches.length; i++) {
      var m = matches[i];
      var list = byNode.get(m.node);
      if (!list) {
        list = [];
        byNode.set(m.node, list);
      }
      list.push(i);
    }

    byNode.forEach(function (indices, textNode) {
      // Sort descending by offset so splits don't invalidate later offsets.
      indices.sort(function (a, b) {
        return matches[b].offset - matches[a].offset;
      });
      for (var j = 0; j < indices.length; j++) {
        var idx = indices[j];
        var m = matches[idx];
        var range = document.createRange();
        range.setStart(m.node, m.offset);
        range.setEnd(m.node, m.offset + m.length);
        var mark = document.createElement('mark');
        mark.className = 'mpe-find-match';
        mark.setAttribute('data-mpe-match-idx', String(idx));
        try {
          range.surroundContents(mark);
        } catch (e) {
          // surroundContents fails if the range crosses element boundaries.
          // In practice our matches are within a single text node, so this
          // should not happen; skip on failure to keep the widget usable.
          continue;
        }
      }
    });
  }

  function clearHighlights() {
    var root = getContainer();
    if (!root) {
      return;
    }
    var marks = root.querySelectorAll('mark.mpe-find-match');
    for (var i = 0; i < marks.length; i++) {
      var mark = marks[i];
      var parent = mark.parentNode;
      if (!parent) {
        continue;
      }
      // Replace the <mark> with its text content, then normalize the parent
      // to merge adjacent text nodes back together.
      while (mark.firstChild) {
        parent.insertBefore(mark.firstChild, mark);
      }
      parent.removeChild(mark);
      parent.normalize();
    }
    currentIndex = -1;
  }

  function updateCount() {
    if (!countEl) {
      return;
    }
    if (matches.length === 0) {
      countEl.textContent = lastQuery ? '0/0' : '';
    } else {
      countEl.textContent = currentIndex + 1 + '/' + matches.length;
    }
  }

  function setCurrent(idx) {
    // Clear previous current marker.
    var prev = document.querySelector(
      'mark.mpe-find-match.mpe-find-match-current',
    );
    if (prev) {
      prev.classList.remove('mpe-find-match-current');
    }
    if (idx < 0 || idx >= matches.length) {
      currentIndex = -1;
      updateCount();
      return;
    }
    currentIndex = idx;
    // The <mark> elements carry data-mpe-match-idx; find the right one.
    var mark = document.querySelector(
      'mark.mpe-find-match[data-mpe-match-idx="' + idx + '"]',
    );
    if (mark) {
      mark.classList.add('mpe-find-match-current');
      mark.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    updateCount();
  }

  function goTo(idx) {
    if (matches.length === 0) {
      return;
    }
    // Wrap around in both directions.
    var n = matches.length;
    idx = ((idx % n) + n) % n;
    setCurrent(idx);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
