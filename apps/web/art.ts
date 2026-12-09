// A projected trefoil swept by a ring of points. The page never loads an external image.
export function draw(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const tau = Math.PI * 2,
        { cos, sin } = Math;
    const paint = () => {
        const w = canvas.clientWidth,
            h = canvas.clientHeight,
            d = Math.min(devicePixelRatio, 2);
        canvas.width = w * d;
        canvas.height = h * d;
        const scale = Math.min(w, h * 1.21) / 8.15;
        ctx.setTransform(d, 0, 0, d, (w * d) / 2, (h * d) / 2);
        const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, scale * 4);
        glow.addColorStop(0, '#6544cf30');
        glow.addColorStop(1, '#38217700');
        ctx.fillStyle = glow;
        ctx.fillRect(-w / 2, -h / 2, w, h);
        const points: number[][] = [];
        for (let i = 0; i < 420; i++) {
            const t = (tau * i) / 420,
                angle = 2 * t + 0.55,
                r = 2.1 + 0.91 * cos(3 * t),
                z = 1.13 * sin(3 * t);
            for (let j = 0; j < 56; j++) {
                const a = (tau * j) / 56 + t * 3;
                const radius = r + 0.82 * cos(a),
                    x = radius * cos(angle),
                    y = radius * sin(angle),
                    depth = z + 0.82 * sin(a);
                points.push([x, 0.81 * y - 0.59 * depth, 0.59 * y + 0.81 * depth, cos(a + t)]);
            }
        }
        points.sort((a, b) => a[2] - b[2]);
        for (const [x, y, z, f] of points) {
            const l = 0.5 + z / 7;
            ctx.fillStyle =
                'hsla(' +
                (258 + 15 * f) +
                ',100%,' +
                (51 + 38 * l + 7 * f) +
                '%,' +
                (0.22 + 0.75 * l) +
                ')';
            ctx.beginPath();
            ctx.arc(x * scale, y * scale, Math.max(0.42, scale * (0.007 + 0.016 * l)), 0, tau);
            ctx.fill();
        }
    };
    new ResizeObserver(paint).observe(canvas);
}
