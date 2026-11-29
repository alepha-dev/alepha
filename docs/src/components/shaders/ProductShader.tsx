import { useEffect, useRef } from "react";

export type ProductShaderVariant = "alepha" | "framework" | "lore" | "bay";

export interface ProductShaderProps {
  variant: ProductShaderVariant;
  className?: string;
}

const VERTEX_SHADER = /* glsl */ `
  attribute vec2 aPosition;
  varying vec2 vUv;

  void main() {
    vUv = aPosition * 0.5 + 0.5;
    gl_Position = vec4(aPosition, 0.0, 1.0);
  }
`;

/**
 * Four semantic ecosystem shaders with an optical reading zone in the center:
 * - 0 (`alepha`): Three crisp orbital trajectories (Framework rose, Lore violet,
 *   Bay cyan) curving in from the left and right wings and locking into an
 *   emerald phase ring around a calm central reading zone.
 * - 1 (`framework`): Harmonic structured lattice planes.
 * - 2 (`lore`): Astrolabe dial arcs and subtle ticks tracking pointer gaze.
 * - 3 (`bay`): Concentric harbor standing waves and containment bulkheads.
 *
 * All four clear the center behind the headline/copy (`readingZone`) so text
 * sits on pure `#010409` or `#ffffff` with full WCAG AAA contrast, while the
 * periphery stays crisp in both dark and light modes.
 */
const FRAGMENT_SHADER = /* glsl */ `
  precision mediump float;

  varying vec2 vUv;
  uniform vec2 uResolution;
  uniform float uTime;
  uniform float uDark;
  uniform float uVariant;
  uniform vec2 uMouse;

  mat2 rot(float a) {
    float s = sin(a);
    float c = cos(a);
    return mat2(c, -s, s, c);
  }

  void main() {
    vec2 uv = (vUv * uResolution * 2.0 - uResolution) / max(uResolution.y, 1.0);

    // Protect the central vertical column (including above the hero logo) so
    // there is zero crossing pinch over the mark and pure contrast under text,
    // while letting the field live vividly in the left and right wings.
    float centerDist = length(vec2(uv.x * 1.12, (uv.y - 0.04) * 0.52));
    float readingClear = smoothstep(0.46, 0.98, centerDist);
    float edgeFade = smoothstep(-1.08, -0.25, uv.y) * smoothstep(2.35, 0.75, abs(uv.x));

    vec3 colAlepha = uDark > 0.5 ? vec3(0.20, 0.84, 0.58) : vec3(0.07, 0.52, 0.24);
    vec3 colFrame  = uDark > 0.5 ? vec3(0.88, 0.18, 0.49) : vec3(0.76, 0.12, 0.36);
    vec3 colLore   = uDark > 0.5 ? vec3(0.66, 0.54, 0.98) : vec3(0.42, 0.22, 0.80);
    vec3 colBay    = uDark > 0.5 ? vec3(0.22, 0.75, 0.98) : vec3(0.02, 0.34, 0.72);

    float density = 0.0;
    vec3 tint = colAlepha;

    if (uVariant < 0.5) {
      // ALEPHA: Three crisp orbital arcs (Framework, Lore, Bay) locking into an
      // emerald phase ring around the periphery, echoing folded wing geometry.
      vec2 p = uv - vec2(uMouse.x * 0.05, uMouse.y * 0.04);

      vec2 q1 = p * rot(0.36);
      float arc1 = abs(length(q1 * vec2(0.62, 1.18)) - 0.88 + 0.04 * sin(q1.x * 3.0 + uTime * 0.45));

      vec2 q2 = p * rot(-0.36);
      float arc2 = abs(length(q2 * vec2(0.62, 1.18)) - 0.88 + 0.04 * cos(q2.x * 3.0 - uTime * 0.40));

      vec2 q3 = p * rot(0.04 * sin(uTime * 0.3));
      float arc3 = abs(length(q3 * vec2(0.54, 1.02)) - 0.96);

      // Faceted origami chord lines in the outer wings
      float facetL = abs(p.y - (p.x + 1.05) * 0.48) + 0.02;
      float facetR = abs(p.y + (p.x - 1.05) * 0.48) + 0.02;
      float wingMask = smoothstep(0.65, 1.25, abs(p.x)) * exp(-abs(p.y) * 1.8);

      float l1 = 0.0085 / (arc1 + 0.011);
      float l2 = 0.0085 / (arc2 + 0.011);
      float l3 = 0.0075 / (arc3 + 0.012);
      float wf = (0.005 / facetL + 0.005 / facetR) * wingMask;

      float phaseLock = exp(-abs(arc1 - arc2) * 14.0) * exp(-abs(length(p * vec2(0.6, 1.1)) - 0.88) * 6.0);

      tint = normalize(
        colFrame * l1 +
        colLore * l2 +
        colBay * l3 +
        colAlepha * (phaseLock * 2.4 + wf * 1.8) +
        0.001
      );
      density = (l1 + l2 + l3) * 0.28 + phaseLock * 0.36 + wf * 0.24;
    } else if (uVariant < 1.5) {
      // FRAMEWORK: Harmonic structured lattice
      vec2 p = (uv - vec2(0.0, 0.08)) * rot(0.38);
      float wave = sin(p.x * 3.2 + sin(p.y * 2.4 + uTime * 0.55)) * 0.2;
      float spine = abs(p.x + wave);
      float planes = abs(sin((p.x + wave) * 8.5 - uTime * 0.45)) * 0.16 + 0.022;
      float colEnv = exp(-abs(p.x) * 1.4);
      density = (0.036 / (spine + 0.055) + 0.011 / planes) * colEnv * 0.48;
      tint = mix(colFrame, colLore, smoothstep(-0.85, 0.85, p.y));
    } else if (uVariant < 2.5) {
      // LORE: Astrolabe dial arcs and ticks around the periphery
      vec2 center = vec2(uMouse.x * 0.12, 0.05 + uMouse.y * 0.08);
      vec2 d = uv - center;
      float r = length(d * vec2(0.75, 1.0));
      float a = atan(d.y, d.x);

      float ring1 = abs(r - 0.68) + 0.004 * sin(a * 6.0 + uTime * 0.6);
      float ring2 = abs(r - 0.92) + 0.004 * cos(a * 10.0 - uTime * 0.4);
      float ticks = smoothstep(0.92, 1.0, cos(a * 24.0 + uTime * 0.18)) * exp(-abs(r - 0.80) * 34.0);

      density = (0.008 / (ring1 + 0.010) + 0.007 / (ring2 + 0.011)) * 0.48 + ticks * 0.40;
      tint = uDark > 0.5
        ? mix(colLore, vec3(0.92, 0.94, 1.0), 0.24)
        : colLore;
    } else {
      // BAY: Calm concentric harbor standing waves and containment bulkheads
      vec2 p = uv - vec2(0.0, 0.06);
      float r = length(p * vec2(0.68, 1.08));
      float ripple = abs(sin(r * 10.0 - uTime * 0.58));
      float shell = exp(-abs(r - 0.88) * 1.45);
      float horizon = 0.010 / (abs(uv.y + 0.52 + 0.025 * sin(uv.x * 2.8 + uTime * 0.4)) + 0.016);
      density = (0.044 / (ripple + 0.085)) * shell * 0.78 + horizon * 0.42;
      tint = uDark > 0.5
        ? mix(colBay, vec3(0.75, 0.94, 1.0), 0.22)
        : colBay;
    }

    density = clamp(density * readingClear * edgeFade, 0.0, 0.92);

    if (uDark > 0.5) {
      gl_FragColor = vec4(tint, clamp(density * 1.38, 0.0, 0.76));
    } else {
      float alpha = clamp(density * 0.92, 0.0, 0.48);
      gl_FragColor = vec4(tint, alpha);
    }
  }
`;

const VARIANT_INDEX: Record<ProductShaderVariant, number> = {
  alepha: 0,
  framework: 1,
  lore: 2,
  bay: 3,
};

const ProductShader = (props: ProductShaderProps) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof window === "undefined") return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    const canvas = document.createElement("canvas");
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "low-power",
      preserveDrawingBuffer: false,
    });

    if (!gl) {
      return;
    }

    if (isSoftwareRenderer(gl)) {
      const lose = gl.getExtension("WEBGL_lose_context");
      lose?.loseContext();
      return;
    }

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    container.appendChild(canvas);
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const aPos = gl.getAttribLocation(program, "aPosition");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uResolution = gl.getUniformLocation(program, "uResolution");
    const uTime = gl.getUniformLocation(program, "uTime");
    const uDark = gl.getUniformLocation(program, "uDark");
    const uVariant = gl.getUniformLocation(program, "uVariant");
    const uMouse = gl.getUniformLocation(program, "uMouse");

    let isDark =
      document.documentElement.getAttribute("data-theme") !== "light";
    let isVisible = true;
    const mouse = { x: 0, y: 0 };

    const updateSize = () => {
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
    };

    const renderFrame = (seconds: number) => {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(uResolution, canvas.width, canvas.height);
      gl.uniform1f(uTime, seconds);
      gl.uniform1f(uDark, isDark ? 1.0 : 0.0);
      gl.uniform1f(uVariant, VARIANT_INDEX[props.variant]);
      gl.uniform2f(uMouse, mouse.x, mouse.y);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    updateSize();
    renderFrame(1.8);

    const themeObserver = new MutationObserver(() => {
      isDark = document.documentElement.getAttribute("data-theme") !== "light";
      if (reducedMotion || !isVisible) {
        renderFrame(1.8);
      }
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class"],
    });

    const resizeObserver = new ResizeObserver(() => {
      updateSize();
      renderFrame(1.8);
    });
    resizeObserver.observe(container);

    if (reducedMotion) {
      return () => {
        themeObserver.disconnect();
        resizeObserver.disconnect();
        if (buffer) gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
        canvas.remove();
      };
    }

    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? false;
      },
      { threshold: 0.05 },
    );
    intersectionObserver.observe(container);

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      mouse.x = Math.max(
        -1,
        Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1),
      );
      mouse.y = Math.max(
        -1,
        Math.min(1, -(((event.clientY - rect.top) / rect.height) * 2 - 1)),
      );
    };
    window.addEventListener("pointermove", onPointerMove, { passive: true });

    let rafId = 0;
    const startAt = performance.now();
    let lastFrameAt = 0;
    const frameInterval = 1000 / 30;

    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      if (!isVisible || document.hidden) return;
      if (now - lastFrameAt < frameInterval) return;
      lastFrameAt = now;
      renderFrame((now - startAt) * 0.001);
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", onPointerMove);
      intersectionObserver.disconnect();
      themeObserver.disconnect();
      resizeObserver.disconnect();
      if (buffer) gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    };
  }, [props.variant]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className={`product-shader ${props.className ?? ""}`}
    />
  );
};

export default ProductShader;

function compileShader(
  gl: WebGLRenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function isSoftwareRenderer(gl: WebGLRenderingContext): boolean {
  const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
  if (!debugInfo) return false;
  const renderer = String(
    gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) ?? "",
  ).toLowerCase();
  return (
    renderer.includes("llvmpipe") ||
    renderer.includes("swiftshader") ||
    renderer.includes("microsoft basic")
  );
}
