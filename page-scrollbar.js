(() => {
  'use strict';

  const scrollbar = document.getElementById('pageScrollbar');
  const thumb = document.getElementById('pageScrollbarThumb');
  if (!scrollbar || !thumb) return;

  let dragStartY = 0;
  let dragStartTop = 0;
  let thumbTravel = 0;
  let scrollRange = 0;

  function update() {
    const viewport = document.documentElement.clientHeight;
    const pageHeight = document.documentElement.scrollHeight;
    scrollRange = Math.max(0, pageHeight - viewport);
    const trackHeight = scrollbar.clientHeight;
    const thumbHeight = Math.min(trackHeight, Math.max(24, trackHeight * viewport / pageHeight));
    thumbTravel = trackHeight - thumbHeight;

    scrollbar.classList.toggle('visible', scrollRange > 1 && thumbTravel > 0);
    thumb.style.height = `${thumbHeight}px`;
    thumb.style.transform = `translateY(${scrollRange ? window.scrollY / scrollRange * thumbTravel : 0}px)`;
    scrollbar.setAttribute('aria-valuenow', String(scrollRange ? Math.round(window.scrollY / scrollRange * 100) : 0));
  }

  function scrollFromPointer(clientY) {
    const trackTop = scrollbar.getBoundingClientRect().top;
    const thumbHeight = thumb.offsetHeight;
    const top = Math.max(0, Math.min(thumbTravel, clientY - trackTop - thumbHeight / 2));
    window.scrollTo(0, thumbTravel ? top / thumbTravel * scrollRange : 0);
  }

  thumb.addEventListener('pointerdown', event => {
    event.preventDefault();
    dragStartY = event.clientY;
    dragStartTop = window.scrollY / Math.max(1, scrollRange) * thumbTravel;
    thumb.setPointerCapture(event.pointerId);
    scrollbar.classList.add('dragging');
  });

  thumb.addEventListener('pointermove', event => {
    if (!thumb.hasPointerCapture(event.pointerId)) return;
    const top = Math.max(0, Math.min(thumbTravel, dragStartTop + event.clientY - dragStartY));
    window.scrollTo(0, thumbTravel ? top / thumbTravel * scrollRange : 0);
  });

  thumb.addEventListener('pointerup', () => scrollbar.classList.remove('dragging'));
  thumb.addEventListener('pointercancel', () => scrollbar.classList.remove('dragging'));

  scrollbar.addEventListener('pointerdown', event => {
    if (event.target !== scrollbar) return;
    scrollFromPointer(event.clientY);
  });

  scrollbar.addEventListener('keydown', event => {
    const page = document.documentElement.clientHeight;
    const keyMoves = { ArrowUp: -48, ArrowDown: 48, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
    if (!(event.key in keyMoves)) return;
    event.preventDefault();
    const movement = keyMoves[event.key];
    window.scrollTo(0, Number.isFinite(movement) ? window.scrollY + movement : movement < 0 ? 0 : scrollRange);
  });

  window.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
  new ResizeObserver(update).observe(document.body);
  new MutationObserver(update).observe(document.body, { childList: true, subtree: true });
  update();
})();
