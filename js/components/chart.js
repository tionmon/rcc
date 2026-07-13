const DEFAULT_HEIGHT = 224;

function readCssColor(canvas, name, fallback) {
  const value = getComputedStyle(canvas).getPropertyValue(name).trim();
  return value || fallback;
}

function normalizePoint(point, index) {
  if (typeof point === 'number') {
    return { value: Number.isFinite(point) ? point : 0, label: String(index + 1) };
  }

  const value = Number(point?.value ?? point?.y ?? 0);
  return {
    value: Number.isFinite(value) ? value : 0,
    label: String(point?.label ?? point?.x ?? index + 1),
  };
}

function normalizeOptions(options = {}) {
  return {
    data: Array.isArray(options.data) ? options.data.map(normalizePoint) : [],
    color: options.color,
    fillColor: options.fillColor,
    gridColor: options.gridColor,
    textColor: options.textColor,
    lineWidth: Number(options.lineWidth) || 2,
    min: Number.isFinite(options.min) ? Number(options.min) : undefined,
    max: Number.isFinite(options.max) ? Number(options.max) : undefined,
    maxPoints: Math.max(2, Number(options.maxPoints) || 40),
    gridLines: Math.max(2, Number(options.gridLines) || 4),
    showDots: options.showDots !== false,
    showLabels: options.showLabels !== false,
    formatValue: typeof options.formatValue === 'function'
      ? options.formatValue
      : (value) => new Intl.NumberFormat().format(value),
    ariaLabel: options.ariaLabel || '',
    ariaText: options.ariaText,
    animationDuration: Math.max(0, Number(options.animationDuration) || 240),
  };
}

function interpolatePoints(from, to, progress) {
  return to.map((point, index) => ({
    ...point,
    value: (from[index]?.value ?? point.value) +
      (point.value - (from[index]?.value ?? point.value)) * progress,
  }));
}

function easeOutCubic(value) {
  return 1 - ((1 - value) ** 3);
}

/**
 * Create a responsive line chart on an existing canvas.
 * @param {HTMLCanvasElement} canvas
 * @param {object} options
 * @returns {{update: (options: object) => object, destroy: () => void}}
 */
export function createLineChart(canvas, options = {}) {
  if (!(canvas instanceof HTMLCanvasElement)) {
    throw new TypeError('createLineChart requires a canvas element');
  }

  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('Canvas 2D context is not available');
  }

  let settings = normalizeOptions(options);
  let renderedData = settings.data.slice(-settings.maxPoints);
  let frameId = 0;
  let destroyed = false;
  let animationStartedAt = 0;
  let animationFrom = renderedData;
  let animationTo = renderedData;
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  canvas.setAttribute('role', 'img');

  function updateAria(points = animationTo) {
    if (!points.length) {
      canvas.setAttribute('aria-label', settings.ariaLabel || 'No chart data');
      return;
    }

    const values = points.map((point) => point.value);
    const summary = typeof settings.ariaText === 'function'
      ? settings.ariaText(points)
      : settings.ariaText;
    const generated = `${settings.ariaLabel || 'Line chart'}. ` +
      `${points.length} points. Latest ${settings.formatValue(values.at(-1))}; ` +
      `minimum ${settings.formatValue(Math.min(...values))}; ` +
      `maximum ${settings.formatValue(Math.max(...values))}.`;
    canvas.setAttribute('aria-label', String(summary || generated));
  }

  function resizeCanvas() {
    const bounds = canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(bounds.width || canvas.clientWidth || 640));
    const height = Math.max(1, Math.round(bounds.height || canvas.clientHeight || DEFAULT_HEIGHT));
    const ratio = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);

    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { width, height };
  }

  function draw(points) {
    if (destroyed) return;

    const { width, height } = resizeCanvas();
    context.clearRect(0, 0, width, height);

    const color = settings.color || readCssColor(canvas, '--color-primary', '#2563eb');
    const gridColor = settings.gridColor || readCssColor(canvas, '--color-border', '#dbe3ef');
    const textColor = settings.textColor || readCssColor(canvas, '--color-text-muted', '#64748b');
    const fillColor = settings.fillColor || `${color}18`;
    const padding = { top: 14, right: 14, bottom: settings.showLabels ? 28 : 14, left: 54 };
    const plotWidth = Math.max(1, width - padding.left - padding.right);
    const plotHeight = Math.max(1, height - padding.top - padding.bottom);

    if (!points.length) {
      context.fillStyle = textColor;
      context.font = '13px system-ui, sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText('No data', width / 2, height / 2);
      return;
    }

    const values = points.map((point) => point.value);
    let minimum = settings.min ?? Math.min(...values, 0);
    let maximum = settings.max ?? Math.max(...values, 1);
    if (maximum <= minimum) maximum = minimum + 1;
    const span = maximum - minimum;

    context.lineWidth = 1;
    context.strokeStyle = gridColor;
    context.fillStyle = textColor;
    context.font = '11px system-ui, sans-serif';
    context.textAlign = 'right';
    context.textBaseline = 'middle';

    for (let index = 0; index <= settings.gridLines; index += 1) {
      const progress = index / settings.gridLines;
      const y = padding.top + (plotHeight * progress);
      context.beginPath();
      context.moveTo(padding.left, y);
      context.lineTo(width - padding.right, y);
      context.stroke();
      const value = maximum - (span * progress);
      context.fillText(settings.formatValue(value), padding.left - 8, y);
    }

    const xAt = (index) => padding.left + (points.length === 1
      ? plotWidth / 2
      : (plotWidth * index) / (points.length - 1));
    const yAt = (value) => padding.top + plotHeight - ((value - minimum) / span) * plotHeight;

    context.beginPath();
    points.forEach((point, index) => {
      const x = xAt(index);
      const y = yAt(point.value);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.lineTo(xAt(points.length - 1), padding.top + plotHeight);
    context.lineTo(xAt(0), padding.top + plotHeight);
    context.closePath();
    context.fillStyle = fillColor;
    context.fill();

    context.beginPath();
    points.forEach((point, index) => {
      const x = xAt(index);
      const y = yAt(point.value);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    });
    context.strokeStyle = color;
    context.lineWidth = settings.lineWidth;
    context.lineJoin = 'round';
    context.lineCap = 'round';
    context.stroke();

    if (settings.showDots && points.length <= 24) {
      context.fillStyle = color;
      points.forEach((point, index) => {
        context.beginPath();
        context.arc(xAt(index), yAt(point.value), 2.5, 0, Math.PI * 2);
        context.fill();
      });
    }

    if (settings.showLabels) {
      const labelCount = Math.min(5, points.length);
      context.fillStyle = textColor;
      context.font = '11px system-ui, sans-serif';
      context.textBaseline = 'top';
      for (let index = 0; index < labelCount; index += 1) {
        const pointIndex = Math.round((points.length - 1) * (index / Math.max(1, labelCount - 1)));
        context.textAlign = pointIndex === 0 ? 'left' : pointIndex === points.length - 1 ? 'right' : 'center';
        context.fillText(points[pointIndex].label, xAt(pointIndex), height - padding.bottom + 8);
      }
    }

    renderedData = points;
  }

  function animate(timestamp) {
    if (destroyed) return;
    if (!animationStartedAt) animationStartedAt = timestamp;
    const duration = motionQuery.matches ? 0 : settings.animationDuration;
    const progress = duration === 0 ? 1 : Math.min(1, (timestamp - animationStartedAt) / duration);
    draw(interpolatePoints(animationFrom, animationTo, easeOutCubic(progress)));
    if (progress < 1) frameId = requestAnimationFrame(animate);
    else frameId = 0;
  }

  function scheduleDraw(animateChange = false) {
    cancelAnimationFrame(frameId);
    frameId = 0;
    animationStartedAt = 0;

    if (animateChange && !motionQuery.matches && settings.animationDuration > 0) {
      frameId = requestAnimationFrame(animate);
    } else {
      renderedData = animationTo;
      frameId = requestAnimationFrame(() => {
        frameId = 0;
        draw(renderedData);
      });
    }
  }

  function update(nextOptions = {}) {
    if (destroyed) return controller;
    animationFrom = renderedData;
    settings = normalizeOptions({ ...settings, ...nextOptions });
    animationTo = settings.data.slice(-settings.maxPoints);
    updateAria(animationTo);
    scheduleDraw(true);
    return controller;
  }

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => scheduleDraw(false))
    : null;
  resizeObserver?.observe(canvas);

  const onMotionChange = () => scheduleDraw(false);
  motionQuery.addEventListener?.('change', onMotionChange);
  const onWindowResize = () => scheduleDraw(false);
  window.addEventListener('resize', onWindowResize, { passive: true });

  const controller = {
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimationFrame(frameId);
      resizeObserver?.disconnect();
      motionQuery.removeEventListener?.('change', onMotionChange);
      window.removeEventListener('resize', onWindowResize);
      context.clearRect(0, 0, canvas.width, canvas.height);
    },
  };

  updateAria(animationTo);
  scheduleDraw(false);
  return controller;
}

export default createLineChart;
