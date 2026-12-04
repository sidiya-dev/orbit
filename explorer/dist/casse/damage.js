const svgNS = 'http://www.w3.org/2000/svg';

function shape(tag, attributes) {
  const element = document.createElementNS(svgNS, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}

const point = (angle, distance) => [
  100 + Math.cos(angle) * distance,
  100 + Math.sin(angle) * distance,
].map(value => value.toFixed(1)).join(',');

export function tearSurface(surface, x, y, progress, animate) {
  const box = surface.getBoundingClientRect();
  let layer = surface.querySelector(':scope > .tear-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.className = 'tear-layer';
    layer.setAttribute('aria-hidden', 'true');
    surface.classList.add('torn-surface');
    surface.append(layer);
  }

  const mark = shape('svg', { viewBox: '0 0 200 200', class: 'tear-mark' });
  const size = (34 + 134 * progress) * (.8 + Math.random() * .4);
  Object.assign(mark.style, {
    left: `${8 + Math.max(0, Math.min(1, x)) * 84}%`,
    top: `${15 + Math.max(0, Math.min(1, y)) * 70}%`,
    width: `${Math.min(size, box.width * .65)}px`,
  });

  const rotation = Math.random() * Math.PI * 2;
  const rim = [];
  const cracks = [];
  for (let i = 0; i < 12; i++) {
    const angle = rotation + i * Math.PI / 6;
    const depth = (6 + progress * 25) * (.5 + Math.random());
    const start = point(angle, depth);
    rim.push(start);
    if (i % 2 === 0) {
      const fork = point(angle + .2, 40 + Math.random() * 16);
      const tip = point(angle - .16, 68 + Math.random() * 28);
      cracks.push(`M${start} L${fork} L${tip} M${fork} L${point(angle + .48, 71)}`);
    }
  }
  mark.append(
    shape('path', { d: cracks.join(' '), class: 'tear-cracks' }),
    shape('polygon', { points: rim.join(' '), class: 'tear-hole' }),
  );
  layer.append(mark);

  if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  mark.animate([{ opacity: .45, transform: 'translate(-50%,-50%) scale(.55)' },
    { opacity: 1, transform: 'translate(-50%,-50%) scale(1)' }], { duration: 220, easing: 'ease-out' });
  for (let i = 0; i < 7; i++) {
    const shard = shape('polygon', { points: '98,98 105,96 102,105', class: 'tear-shard' });
    mark.append(shard);
    const angle = rotation + i * Math.PI * 2 / 7;
    shard.animate([
      { opacity: 1, transform: 'translate(0,0)' },
      { opacity: 0, transform: `translate(${Math.cos(angle) * 42}px,${Math.sin(angle) * 42}px) rotate(30deg)` },
    ], { duration: 260 + Math.random() * 180, easing: 'ease-out' }).onfinish = () => shard.remove();
  }
}
