"use strict";

const $ = (selector, root = document) => root.querySelector(selector);
const all = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const inspector = $("#inspector");
const overview = $("#overview");
const reel = $("video", overview);
const fps = 16;

const sectionLinks = all(".sections a:not(.home)");
const sections = sectionLinks.map((link) => $(link.hash));
let activeLink;
let pendingScroll = false;
function updateSection() {
  pendingScroll = false;
  const threshold = Math.max(100, innerHeight * 0.22);
  let current = 0;
  for (const [index, section] of sections.entries()) {
    if (section.getBoundingClientRect().top <= threshold) current = index;
  }
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) {
    current = sections.length - 1;
  }
  if (activeLink === sectionLinks[current]) return;
  activeLink?.removeAttribute("aria-current");
  activeLink = sectionLinks[current];
  activeLink.setAttribute("aria-current", "location");
}
function scheduleSectionUpdate() {
  if (pendingScroll) return;
  pendingScroll = true;
  requestAnimationFrame(updateSection);
}
window.addEventListener("scroll", scheduleSectionUpdate, { passive: true });
window.addEventListener("resize", scheduleSectionUpdate);
document.addEventListener("toggle", scheduleSectionUpdate, true);
updateSection();

function setChoice(buttons, active) {
  for (const button of buttons) {
    button.setAttribute("aria-pressed", String(button === active));
  }
}

function setPlayLabel(button, playing, subject) {
  const text = (playing ? "Pause " : "Play ") + subject;
  button.classList.toggle("playing", playing);
  button.setAttribute("aria-label", text);
  button.title = text;
}

function observeVisibility(element, onChange, margin = "0px") {
  if (!("IntersectionObserver" in window)) {
    onChange(true);
    return;
  }
  const observer = new IntersectionObserver(([entry]) => onChange(entry.isIntersecting), {
    rootMargin: margin,
  });
  observer.observe(element);
}

// A single decoded frame contains every method in the same sequence.
// Each viewer draws its own panels from that frame, including during scrubbing.
class FramePlayer {
  constructor(root, lastFrame, render) {
    this.last = lastFrame;
    this.render = render;
    this.video = document.createElement("video");
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.preload = "auto";
    this.frame = 0;
    this.panels = $(".panels", root);
    this.playAfterLoad = false;
    this.request = null;
    this.blobURL = null;
    this.animation = 0;

    const controls = $(".transport", root);
    controls.append($("#controls").content.cloneNode(true));
    this.slider = $("input", controls);
    this.slider.max = lastFrame;
    this.output = $("output", controls);
    this.fallback = $(".fallback", controls);
    this.playButton = $(".play", controls);
    this.buttons = all("input,button", controls);

    this.playButton.onclick = () => this.toggle();
    $(".earlier", controls).onclick = () => this.seek(this.frame - 1);
    $(".later", controls).onclick = () => this.seek(this.frame + 1);
    this.slider.oninput = () => this.seek(this.slider.valueAsNumber);
    this.video.onloadedmetadata = () => {
      this.video.currentTime = (this.frame + 0.05) / fps;
      if (this.playAfterLoad) this.play();
    };
    this.video.onloadeddata = () => {
      this.buttons.forEach((button) => (button.disabled = false));
      this.paint();
    };
    this.video.onseeked = () => this.paint();
    this.video.onplay = () => {
      setPlayLabel(this.playButton, true, "video");
      this.tick();
    };
    this.video.onpause = () => {
      setPlayLabel(this.playButton, false, "video");
      cancelAnimationFrame(this.animation);
    };
    this.video.onended = () => {
      this.showFrame(this.last);
      this.paint();
    };
    this.video.onerror = () => {
      if (!this.video.hasAttribute("src")) return;
      this.fallback.hidden = false;
      if (this.panels) this.panels.hidden = true;
    };
    this.showFrame(0);
    observeVisibility(root, (visible) => {
      if (!visible && !this.video.paused) this.pause();
    });
  }

  clear() {
    this.pause();
    this.request?.abort();
    this.video.removeAttribute("src");
    this.video.load();
    if (this.blobURL) URL.revokeObjectURL(this.blobURL);
    this.blobURL = null;
  }

  async load(url, frame, autoplay = false) {
    this.clear();
    const request = new AbortController();
    this.request = request;
    this.playAfterLoad = autoplay;
    this.fallback.hidden = true;
    this.fallback.href = url;
    if (this.panels) {
      this.panels.hidden = false;
      this.panels.setAttribute("aria-busy", "true");
    }
    this.buttons.forEach((button) => (button.disabled = true));
    this.showFrame(frame);

    // Buffer short comparison clips so frame seeking also works on static
    // hosts without support for HTTP byte ranges. Local files load directly.
    if (location.protocol !== "file:") {
      try {
        const response = await fetch(url, { signal: request.signal });
        if (response.ok) {
          const blob = await response.blob();
          if (request.signal.aborted) return;
          this.blobURL = URL.createObjectURL(blob);
        }
      } catch {
        // Let the media element try the original URL if the fetch failed.
      }
    }
    if (request.signal.aborted) return;
    this.video.src = this.blobURL || url;
    this.video.load();
  }

  showFrame(frame) {
    this.frame = Math.max(0, Math.min(this.last, frame));
    this.slider.value = this.frame;
    this.slider.setAttribute("aria-valuetext", "Frame " + this.frame + " of " + this.last);
    this.output.value = String(this.frame).padStart(2, "0") + " / " + this.last;
  }

  paint() {
    if (this.video.readyState >= 2 && !this.video.seeking) {
      this.render(this.video, this.frame);
      this.panels?.removeAttribute("aria-busy");
    }
  }

  tick() {
    if (this.video.paused) return;
    const frame = Math.min(this.last, Math.floor(this.video.currentTime * fps + 0.001));
    if (frame !== this.frame && !this.video.seeking) {
      this.showFrame(frame);
      this.paint();
    }
    this.animation = requestAnimationFrame(() => this.tick());
  }

  pause() {
    this.playAfterLoad = false;
    this.video.pause();
    cancelAnimationFrame(this.animation);
    setPlayLabel(this.playButton, false, "video");
  }

  play() {
    this.playAfterLoad = false;
    this.video.play().catch(() => setPlayLabel(this.playButton, false, "video"));
  }

  toggle() {
    if (!this.video.paused) {
      this.pause();
      return;
    }
    if (this.frame === this.last) this.seek(0);
    this.play();
  }

  seek(frame) {
    this.pause();
    this.showFrame(frame);
    if (this.video.readyState >= 1) this.video.currentTime = (this.frame + 0.05) / fps;
  }
}

const gallery = $(".gallery");
const samples = all(".sample", gallery);
const galleryToggle = $(".gallery-toggle");
let galleryVisible = false;
let galleryWanted = !motion.matches;
function updateGallery() {
  const run = galleryWanted && galleryVisible && !document.hidden && !inspector.open && !overview.open;
  for (const sample of samples) {
    const video = $("video", sample);
    if (run) {
      video.play().catch(() => {
        if (samples.every((item) => $("video", item).paused))
          setPlayLabel(galleryToggle, false, "gallery");
      });
    } else {
      video.pause();
    }
  }
  setPlayLabel(galleryToggle, run, "gallery");
}
galleryToggle.onclick = () => {
  galleryWanted = !galleryToggle.classList.contains("playing");
  updateGallery();
};
observeVisibility(gallery, (visible) => {
  galleryVisible = visible;
  updateGallery();
});
motion.addEventListener("change", () => {
  galleryWanted = !motion.matches;
  updateGallery();
});

const splitCanvas = $("canvas", inspector);
const splitContext = splitCanvas.getContext("2d");
const split = $(".wipe input", inspector);
function drawSplit(video) {
  const width = video.videoWidth / 2;
  const height = video.videoHeight;
  if (splitCanvas.width !== width || splitCanvas.height !== height) {
    splitCanvas.width = width;
    splitCanvas.height = height;
  }
  const boundary = Math.round((width * split.valueAsNumber) / 100);
  splitContext.drawImage(video, width, 0, width, height, 0, 0, width, height);
  if (boundary > 0) splitContext.drawImage(video, 0, 0, boundary, height, 0, 0, boundary, height);
}
const detailPlayer = new FramePlayer(inspector, 48, drawSplit);
function changeSplit() {
  $(".wipe", inspector).style.setProperty("--split", split.value + "%");
  $(".left-tag", inspector).hidden = split.valueAsNumber < 18;
  $(".right-tag", inspector).hidden = split.valueAsNumber > 82;
  split.setAttribute("aria-valuetext", split.value + "% ground truth");
  detailPlayer.paint();
}
split.oninput = changeSplit;
for (const sample of samples) {
  sample.onclick = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || !inspector.showModal) return;
    event.preventDefault();
    const preview = $("video", sample);
    $("#clip-title").textContent = $("span", sample).textContent;
    splitCanvas.width = preview.videoWidth / 2 || 832;
    splitCanvas.height = preview.videoHeight || 480;
    inspector.showModal();
    updateGallery();
    split.value = "50";
    changeSplit();
    const selected = preview.readyState >= 2 ? Math.floor(preview.currentTime * fps) : 24;
    detailPlayer.load(sample.href, selected, galleryWanted && !motion.matches);
  };
}
$("#watch").onclick = (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || !overview.showModal) return;
  event.preventDefault();
  overview.showModal();
  updateGallery();
  reel.play().catch(() => {
    // The native controls and direct download remain available if playback is blocked.
  });
};
for (const dialog of [inspector, overview]) {
  $(".close", dialog).onclick = () => dialog.close();
  dialog.addEventListener("click", (event) => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (
      event.clientX < box.left ||
      event.clientX > box.right ||
      event.clientY < box.top ||
      event.clientY > box.bottom
    ) dialog.close();
  });
  dialog.addEventListener("close", () => {
    if (dialog === inspector) detailPlayer.clear();
    else reel.pause();
    updateGallery();
  });
}

// Measurements from reference trajectories, recorded frames and original predictions.
// Each series starts at the input frame. The comparison videos use the same indices.
// prettier-ignore
const poseCurves = {
  warehouse: {
    reference: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,29,28,27,26,25,24,23,22,21,20,19,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1,0,1],
    baseline: [0,0.03,0.97,0.92,1.97,1.94,2.95,2.92,3.98,3.95,4.96,4.93,5.97,5.94,6.9,6.87,7.91,7.87,8.79,8.75,9.74,9.7,10.58,10.54,11.5,11.47,12.3,12.26,13.18,13.13,14.02,14.02,14.08,14.09,14.13,14.13,13.63,13.65,12.88,12.93,12.05,12.07,11.12,11.16,10.21,10.21,9.2,9.23,8.24,8.24,7.23,7.25,6.27,6.26,5.27,5.29,4.35,4.34,3.37,3.39,2.46],
    ours: [0,0.98,1.96,2.94,3.97,4.95,5.9,6.88,7.88,8.86,9.78,10.73,11.72,12.71,13.64,14.57,15.56,16.53,17.44,18.35,19.3,20.27,21.19,22.11,23.03,23.97,24.88,25.79,26.7,26.69,26.7,25.84,24.97,24.07,23.13,22.2,21.23,20.24,19.3,18.32,17.32,16.31,15.33,14.35,13.36,12.35,11.35,10.38,9.4,8.4,7.41,6.42,5.45,4.46,3.48,2.49,1.55,0.6,0.47,1.41,2.35],
  },
  brick: {
    reference: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,29,28,27,26,25,24,23,22,21,20,19,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1,0,1],
    baseline: [0,0.03,0.99,0.95,2,1.97,2.99,2.95,4.03,4,4.99,4.94,5.96,5.93,6.88,6.84,7.86,7.83,8.73,8.68,9.65,9.61,10.5,10.46,11.41,11.38,12.24,12.19,13.12,13.07,13.99,13.99,14.1,14.11,14.12,14.11,13.33,13.35,12.47,12.53,11.58,11.59,10.6,10.64,9.65,9.66,8.66,8.7,7.72,7.71,6.68,6.71,5.74,5.73,4.73,4.76,3.83,3.83,2.81,2.83,1.88],
    ours: [0,0.99,1.98,2.94,3.96,4.99,5.91,6.89,7.92,8.93,9.85,10.83,11.83,12.85,13.78,14.75,15.75,16.76,17.7,18.66,19.66,20.67,21.61,22.56,23.55,24.55,25.48,26.45,27.44,27.46,27.47,26.51,25.5,24.55,23.56,22.61,21.6,20.6,19.66,18.69,17.67,16.68,15.71,14.72,13.72,12.74,11.75,10.77,9.79,8.82,7.83,6.83,5.88,4.92,3.95,2.94,2.01,1.1,0.46,1.1,1.97],
  },
  passage: {
    reference: [0.0,1.0,2.0,3.0,4.0,5.0,6.0,7.0,8.0,9.0,10.0,11.0,12.0,13.0,14.0,15.0,16.0,17.0,18.0,19.0,20.0,21.0,22.0,23.0,24.0,25.0,26.0,27.0,28.0,29.0,29.0,28.0,27.0,26.0,25.0,24.0,23.0,22.0,21.0,20.0,19.0,18.0,17.0,16.0,15.0,14.0,13.0,12.0,11.0,10.0,9.0,8.0,7.0,6.0,5.0,4.0,3.0,2.0,1.0,0.0,1.0],
    baseline: [0.0,0.03,1.3,1.56,2.93,2.92,4.28,4.3,5.72,5.69,6.94,6.91,8.23,8.19,9.36,9.32,10.52,10.47,11.55,11.51,12.66,12.61,13.63,13.59,14.65,14.61,15.57,15.52,16.52,16.48,17.37,17.31,18.34,18.29,19.18,19.13,20.14,20.1,21.01,20.95,21.95,21.9,22.79,22.73,23.71,23.67,24.54,24.48,25.46,25.42,26.29,26.23,27.21,27.17,28.03,27.97,28.92,28.89,29.75,29.69,30.69],
    ours: [0.0,0.02,0.94,1.83,2.82,3.68,4.56,5.46,6.4,7.27,8.13,8.99,9.89,10.75,11.57,12.43,13.3,14.17,15.0,15.83,16.69,17.55,18.36,19.21,20.04,20.88,21.68,22.51,23.35,23.39,22.87,22.13,21.36,20.58,19.81,19.03,18.24,17.46,16.72,15.94,15.16,14.38,13.63,12.81,12.04,11.25,10.43,9.59,8.81,8.0,7.2,6.37,5.58,4.79,4.01,3.18,2.42,1.65,0.96,0.71,1.15],
  },
  tilt: {
    reference: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,29,28,27,26,25,24,23,22,21,20,19,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1,0,1],
    baseline: [0,0.03,1.04,1,2.1,2.07,3.09,3.05,4.13,4.1,5.07,5.02,6.04,6.01,6.95,6.91,7.93,7.91,8.84,8.8,9.78,9.75,10.67,10.63,11.62,11.6,12.5,12.45,13.39,13.36,13.76,13.73,12.76,12.79,11.74,11.81,10.77,10.77,9.71,9.74,8.71,8.72,7.67,7.71,6.69,6.68,5.63,5.65,4.63,4.61,3.57,3.59,2.61,2.59,1.57,1.58,0.62,0.61,0.43,0.42,1.39],
    ours: [0,1.02,1.99,2.97,4.04,5.09,5.96,6.97,8.04,9.09,9.97,10.96,12.02,13.08,13.94,14.92,15.99,17.04,17.93,18.89,19.94,21,21.87,22.84,23.87,24.91,25.77,26.74,27.77,27.8,27.79,26.88,25.92,25.01,24.05,23.13,22.14,21.17,20.25,19.29,18.25,17.27,16.32,15.32,14.3,13.33,12.35,11.35,10.34,9.37,8.39,7.39,6.4,5.44,4.47,3.46,2.49,1.55,0.64,0.57,1.48],
  },
  roll: {
    reference: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,29,28,27,26,25,24,23,22,21,20,19,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1,0,1],
    baseline: [0,0.03,1.32,1.28,2.58,2.54,3.78,3.72,4.95,4.92,6.07,6.02,7.17,7.14,8.18,8.13,9.21,9.17,10.16,10.11,11.13,11.1,12,11.96,12.88,12.85,13.7,13.66,14.52,14.51,14.53,14.53,13.7,13.72,12.82,12.86,11.91,11.94,10.97,11,10.06,10.08,9.12,9.16,8.23,8.25,7.3,7.34,6.42,6.44,5.51,5.55,4.65,4.67,3.76,3.8,2.92,2.94,2.05,2.08,1.21],
    ours: [0,0.94,1.88,2.81,3.8,4.73,5.65,6.58,7.54,8.47,9.35,10.27,11.21,12.13,13.02,13.91,14.81,15.71,16.57,17.44,18.3,19.18,20.02,20.85,21.68,22.54,23.38,24.21,25.01,25.22,25.35,24.61,23.9,23.15,22.39,21.62,20.83,20.03,19.26,18.47,17.69,16.87,16.09,15.31,14.51,13.69,12.91,12.14,11.36,10.54,9.77,9,8.22,7.42,6.67,5.91,5.17,4.39,3.64,2.91,2.19],
  },
  pan: {
    reference: [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,29,28,27,26,25,24,23,22,21,20,19,18,17,16,15,14,13,12,11,10,9,8,7,6,5,4,3,2,1,0,1],
    baseline: [0,0,1.09,1.07,2.11,2.1,3.03,3.01,3.94,3.94,4.85,4.83,5.81,5.81,6.63,6.63,7.58,7.58,8.43,8.42,9.37,9.38,10.15,10.14,11.02,11.03,11.78,11.77,12.66,12.65,13.38,13.36,14.13,14.12,14.79,14.77,15.52,15.51,16.17,16.15,16.92,16.91,17.52,17.49,18.21,18.2,18.82,18.79,19.51,19.5,20.08,20.06,20.79,20.78,21.32,21.3,21.98,21.97,22.51,22.5,23.13],
    ours: [0,0.99,1.99,2.98,4,4.99,5.98,6.95,7.94,8.92,9.93,10.9,11.87,12.88,13.89,14.89,15.86,16.88,17.9,18.89,19.86,20.88,21.9,22.88,23.84,24.84,25.83,26.84,27.79,27.8,27.78,26.88,25.9,25,24.05,23.14,22.16,21.22,20.28,19.34,18.36,17.42,16.46,15.51,14.54,13.58,12.6,11.65,10.68,9.72,8.75,7.79,6.84,5.89,4.92,3.95,2.99,2.05,1.09,0.31,0.92],
  },
  dining: {
    reference: [0,0.78,1.58,2.27,2.99,3.77,4.43,5.19,5.96,6.66,7.4,8.18,8.82,9.5,10.23,10.95,11.71,12.41,13.1,13.76,14.54,15.26,15.96,16.82,17.52,18.11,18.92,19.69,20.52,21.32,22.21,23,23.9,24.63,25.5,26.24,27,27.88,28.79,29.74,30.79,31.88,32.92,33.95,35.09,36.11,37.13,38.2,39.19],
    ours: [0,0.68,1.47,2.09,2.81,3.46,4.09,4.68,5.28,5.94,6.55,7.17,7.86,8.57,9.38,10.06,10.97,11.97,12.84,13.57,14.64,15.39,16.46,17.37,18.43,19.34,20.27,21.19,22.13,23.16,24.22,25.19,26.17,27.14,27.97,29.03,30.02,30.88,32.12,33.53,34.57,35.54,36.55,37.22,38.02,38.67,39.36,40.39,41.15],
  },
  bedroom: {
    reference: [0,1.99,4.05,5.95,7.7,9.39,10.98,12.62,14.23,15.81,17.56,19.22,20.87,22.69,24.23,25.7,27,28.11,29.43,30.56,32.04,33.5,34.5,35.82,37.27,38.69,40.08,41.38,42.72,44.23,45.77,47.21,48.64,50.12,51.54,52.97,54.45,55.92,57.53,59.06,60.51,61.91,63.57,65.24,67.17,68.75,70.43,71.86,73.36],
    ours: [0,2.56,5.29,8.17,10.79,13.26,15.87,18.28,20.48,22.7,25.07,27.14,29.42,31.47,33.71,35.73,37.77,39.66,41.49,43.35,44.97,46.6,48.33,49.81,51.27,52.64,54.03,55.34,56.72,57.88,59.11,60.36,61.55,62.52,63.65,64.76,65.76,66.55,67.65,68.54,69.45,70.43,71.69,73.04,74.6,75.78,76.94,78.17,79.65],
  },
  lounge: {
    reference: [0,0.8,1.58,2.45,3.28,4.04,4.97,5.8,6.81,7.63,8.59,9.58,10.53,11.58,12.55,13.62,14.9,15.92,17.26,18.56,19.68,20.29,21.36,22.48,23.13,24.29,25.35,26.26,27.41,28.55,29.58,30.61,31.75,32.92,34.34,35.67,36.76,38.33,39.78,40.78,42.4,43.69,45.33,47.24,49.1,50.43,52.08,53.7,55.09],
    ours: [0,1.26,2.54,3.97,5.33,6.42,7.75,8.9,9.98,10.91,11.83,12.58,13.5,14.07,14.95,15.68,16.42,17.02,17.67,18.36,18.83,19.55,20.14,20.56,21.4,22.07,23.55,24.4,25.46,26.52,28.12,29.76,31.06,32.73,34.08,35.27,36.64,37.38,38,38.68,39.36,39.77,40.47,41.45,42.35,44.66,46.2,47.05,48.59],
  },
};

const poseCaptions = {
  warehouse: [
    "Warehouse",
    "The crate leaves both the reference and MemoryRoPE views. Estimated peak tilt is 26.7° for MemoryRoPE and 14.1° for RayRoPE.",
  ],
  brick: [
    "Brick wall",
    "For a 29° tilt, MemoryRoPE reaches an estimated 27.5° and RayRoPE 14.1°. The newly revealed pillars differ from the reference.",
  ],
  passage: [
    "Passage",
    "The bricks return nearly to level in MemoryRoPE. At frame 60, estimated orientation error is 0.70° for MemoryRoPE and 31.69° for RayRoPE.",
  ],
  tilt: [
    "Rooftops",
    "The rooftops drop toward the lower edge. For a 29° tilt, MemoryRoPE reaches an estimated 27.8° and RayRoPE 13.8°.",
  ],
  pan: [
    "Steps",
    "The steps reappear in MemoryRoPE as the camera turns back. Estimated final orientation error is 0.36° for MemoryRoPE and 24.13° for RayRoPE.",
  ],
  roll: [
    "Garage",
    "The garage door reveals the roll. Estimated peaks are 25.4° for MemoryRoPE and 14.5° for RayRoPE, both below the requested 29°.",
  ],
  dining: [
    "Dining room",
    "The table stays centered. At frame 48, median displacement is 41.2 px for MemoryRoPE and 39.2 px for the recording. Trajectory cosine similarity is 0.992.",
  ],
  bedroom: [
    "Bedroom",
    "The wardrobe initially shifts left faster in MemoryRoPE than in the recording. Trajectory cosine similarity is 0.991.",
  ],
  lounge: [
    "Lounge",
    "The sofa exits on the left. MemoryRoPE falls short of the recorded motion near the end. Trajectory cosine similarity is 0.983.",
  ],
};
const poseRoot = $("#pose-viewer");
const poseButtons = all("[data-pose]", poseRoot);
const poseDatasets = all("[data-dataset]", poseRoot);
const poseStrips = all(".pose-strip", poseRoot);
const posePlayAll = $("#pose-play-all");
const lastPose = new Map();
const requestedPose = new URLSearchParams(location.search).get("pose");
const initialPose = poseButtons.find((button) => button.dataset.pose === requestedPose) ?? poseButtons[0];
let poseQueue = null;
const posePanels = all(".panels canvas", poseRoot);
const plot = $("#pose-curve");
const plotContext = plot.getContext("2d");
let poseSeries;
let poseViews = [];

function drawMotion(frame) {
  if (!poseSeries || !plot.clientWidth) return;
  const w = plot.clientWidth,
    h = plot.clientHeight;
  const ratio = Math.min(2, devicePixelRatio || 1);
  const ctx = plotContext;
  if (plot.width !== Math.round(w * ratio) || plot.height !== Math.round(h * ratio)) {
    plot.width = Math.round(w * ratio);
    plot.height = Math.round(h * ratio);
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const turns = Boolean(poseSeries.baseline);
  const last = poseSeries.reference.length - 1;
  const upper = turns
    ? Math.max(30, 2 * Math.ceil(Math.max(...poseSeries.baseline, ...poseSeries.ours) / 2))
    : Math.ceil(Math.max(...poseSeries.reference, ...poseSeries.ours) / 10) * 10;
  const x = (i) => 48 + ((w - 63) * i) / last;
  const y = (v) => h - 28 - ((h - 40) * v) / upper;
  const line = (points, color, width, dashed = false) => {
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.setLineDash(dashed ? [6, 4] : []);
    ctx.beginPath();
    for (const [u, v] of points) ctx.lineTo(u, v);
    ctx.stroke();
  };
  ctx.font = "13px Inter, sans-serif";
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#606772";
  for (const tick of [0, upper / 2, upper]) {
    ctx.fillText(tick + (turns ? "°" : " px"), 39, y(tick));
    line(
      [
        [x(0), y(tick)],
        [x(last), y(tick)],
      ],
      "#e0e4ea",
      1,
    );
  }
  ctx.textAlign = "center";
  for (let i = 0; i <= 4; i++) ctx.fillText((i * last) / 4, x((i * last) / 4), h - 10);
  line(
    [
      [x(frame), y(upper) - 5],
      [x(frame), y(0) + 5],
    ],
    "#9ca5b1",
    1.5,
  );
  const colors = { baseline: "#bf6418", ours: "#1268b3", reference: "#383e4b" };
  for (const [name, color] of Object.entries(colors)) {
    const values = poseSeries[name];
    if (!values) continue;
    const ref = name === "reference";
    line(
      values.map((v, i) => [x(i), y(v)]),
      color,
      ref ? 1.9 : 2.8,
      ref,
    );
    ctx.beginPath();
    ctx.arc(x(frame), y(values[frame]), ref ? 3 : 4.5, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }
}

// The MP4 header is retained for downloads. Use the page's accessible panel
// captions for playback so the label size stays readable on small screens.
const posePlayer = new FramePlayer(poseRoot, 60, (video, frame) => {
  poseViews.forEach((canvas, i) => {
    const { width, height } = canvas;
    canvas.getContext("2d").drawImage(video, i * width, 56, width, height, 0, 0, width, height);
  });
  drawMotion(frame);
});
function setPoseQueue(queue) {
  poseQueue = queue;
  posePlayer.video.loop = !queue;
  posePlayAll.setAttribute("aria-pressed", String(Boolean(queue)));
  $("span", posePlayAll).textContent = queue ? "Stop" : "Play all";
}
function selectPose(button) {
  const strip = button.closest(".pose-strip");
  const group = poseDatasets.find((item) => item.dataset.dataset === strip.id);
  for (const item of poseStrips) item.hidden = item !== strip;
  lastPose.set(strip, button);
  setChoice(poseDatasets, group);
  setChoice(poseButtons, button);
  $("#pose-index").textContent = button.dataset.move;
}
function showPose(button) {
  const key = button.dataset.pose;
  poseSeries = poseCurves[key];
  const turns = Boolean(poseSeries.baseline);
  const [name, description] = poseCaptions[key];
  selectPose(button);
  $(".pose-panels").classList.toggle("pair", !turns);
  $("#pose-baseline").hidden = !turns;
  $(".legend .baseline", poseRoot).hidden = !turns;
  $(".legend .target", poseRoot).textContent = turns ? "Command" : "Ground truth";
  $("#plot-guide").textContent = turns
    ? "The dashed line shows the requested rotation. Solid lines show rotation estimated from tracked features."
    : "Each curve shows the median distance in pixels that tracked corners move from their initial positions.";
  const quantity = turns ? "Rotation from the first view" : "Median image displacement";
  $("#pose-quantity").textContent = quantity + " by frame";
  plot.setAttribute("aria-label", name + ". " + quantity + " by frame. " + description);
  $("#pose-name").textContent = name + ".";
  $("#pose-note").textContent = description;
  const url = "media/pose-" + key + ".mp4";
  $("#pose-link").href = url;
  poseViews = turns ? posePanels : [posePanels[0], posePanels[2]];
  for (const canvas of poseViews) {
    canvas.width = turns ? 832 : 1024;
    canvas.height = turns ? 480 : 576;
  }
  posePlayer.last = poseSeries.reference.length - 1;
  posePlayer.slider.max = posePlayer.last;
  const autoplay = Boolean(poseQueue) || !motion.matches;
  const start = autoplay ? 0 : turns ? 29 : 48;
  drawMotion(start);
  posePlayer.load(url, start, autoplay && !document.hidden);
}
setPoseQueue(null);
selectPose(initialPose);
for (const button of poseDatasets) {
  button.onclick = () => {
    const strip = document.getElementById(button.dataset.dataset);
    if (!strip.hidden && poseSeries) return;
    setPoseQueue(null);
    showPose(lastPose.get(strip) ?? $("[data-pose]", strip));
  };
}
for (const button of poseButtons) {
  button.onclick = () => {
    if (!poseQueue && poseSeries && button.getAttribute("aria-pressed") === "true") return;
    setPoseQueue(null);
    showPose(button);
  };
}
posePlayAll.onclick = () => {
  if (poseQueue) {
    posePlayer.pause();
    setPoseQueue(null);
    return;
  }
  const [first, ...rest] = all(".pose-strip:not([hidden]) [data-pose]", poseRoot);
  setPoseQueue(rest);
  showPose(first);
};
posePlayer.video.addEventListener("ended", () => {
  if (!poseQueue) return;
  if (poseQueue.length && !document.hidden) showPose(poseQueue.shift());
  else setPoseQueue(null);
});
posePlayer.video.addEventListener("error", () => setPoseQueue(null));
observeVisibility(poseRoot, (visible) => {
  if (visible && !poseSeries) showPose(initialPose);
  if (!visible) {
    posePlayer.pause();
    if (poseQueue) setPoseQueue(null);
  }
});
if ("ResizeObserver" in window) {
  new ResizeObserver(() => drawMotion(posePlayer.frame)).observe(plot);
}

// Keep the original square crops, skipping the caption strip and any trailing camera diagram.
const sceneNotes = {
  "06554":
    "MemoryRoPE retains the warm wood and keeps the painting in view. PPMem follows image motion more closely. VMem crops out the painting.",
  "04965":
    "MemoryRoPE keeps the table centered but overexposes the chandelier. PPMem darkens the room. VMem turns toward the left wall.",
  "03603":
    "MemoryRoPE keeps both windows and the cabinet in view. PPMem adds a blue cast. VMem enlarges the cabinet.",
};
const realRoot = $("#real-viewer");
const realPanels = all(".methods canvas", realRoot).map((canvas) => canvas.getContext("2d"));
const realPlayer = new FramePlayer(realRoot, 48, (video) => {
  const size = realPanels[0].canvas.width;
  realPanels.forEach((context, index) => {
    context.drawImage(video, index * size, video.videoHeight - size, size, size, 0, 0, size, size);
  });
});
const realScenes = all("[data-scene]", realRoot);
function showScene(button, frame) {
  const scene = button.dataset.scene;
  setChoice(realScenes, button);
  $("#scene-name").textContent = button.textContent.trim() + ".";
  $("#observation").textContent = sceneNotes[scene];
  $("#scene-pdf").href = "media/scene-" + scene + ".pdf";
  realPlayer.load("media/scene-" + scene + ".mp4", frame);
}
for (const button of realScenes) {
  button.onclick = () => {
    if (button.getAttribute("aria-pressed") !== "true") showScene(button, realPlayer.frame);
  };
}

// The boxes are the independently projected reference regions at the first
// fully visible return frame. All three methods use identical pixel bounds.
const loops = {
  alley: {
    frame: 42,
    box: [25, 38, 182, 207],
    note: "The sign leaves the reference view for frames 24–35. With the anchor, it reappears inside the marked region at frame 42 but drifts outside by frame 60.",
  },
  yard: {
    frame: 57,
    box: [35, 177, 232, 351],
    note: "The tanks leave the reference view for frames 11–48. Both models recover the grid at frame 57, though spacing and alignment differ from the reference.",
  },
};
let loop = loops.alley;
let zoomReturn = false;
const returnRoot = $("#return-viewer");
const returnScenes = all("[data-loop]", returnRoot);
const moments = all("[data-moment]", returnRoot);
const returnPanels = all("canvas", returnRoot).map((canvas) => canvas.getContext("2d"));
function momentFrame(moment) {
  return { start: 0, peak: 30, return: loop.frame, crop: loop.frame, end: 60 }[moment];
}
function drawReturn(video, frame) {
  if (frame !== loop.frame) zoomReturn = false;
  const [x, y, right, bottom] = loop.box;
  const width = right - x;
  const height = bottom - y;
  returnPanels.forEach((context, index) => {
    const offset = 832 * index;
    if (zoomReturn) {
      const scaledWidth = (width * 480) / height;
      context.fillStyle = "#f4f6f8";
      context.fillRect(0, 0, 832, 480);
      context.drawImage(
        video,
        offset + x,
        y,
        width,
        height,
        (832 - scaledWidth) / 2,
        0,
        scaledWidth,
        480,
      );
    } else {
      context.drawImage(video, offset, 0, 832, 480, 0, 0, 832, 480);
      if (frame === loop.frame) {
        context.strokeStyle = "#182e37";
        context.lineWidth = 7;
        context.strokeRect(x, y, width, height);
        context.strokeStyle = "#53efe7";
        context.lineWidth = 4;
        context.strokeRect(x, y, width, height);
      }
    }
  });
  const active = moments.find(
    ({ dataset }) =>
      momentFrame(dataset.moment) === frame && (dataset.moment === "crop") === zoomReturn,
  );
  setChoice(moments, active);
}
const returnPlayer = new FramePlayer(returnRoot, 60, drawReturn);
function showLoop(button) {
  const key = button.dataset.loop;
  loop = loops[key];
  zoomReturn = false;
  setChoice(returnScenes, button);
  $("#return-note").textContent = loop.note;
  returnPlayer.load("media/revisit-" + key + ".mp4", loop.frame);
}
for (const button of returnScenes) {
  button.onclick = () => {
    if (button.getAttribute("aria-pressed") !== "true") showLoop(button);
  };
}
for (const button of moments) {
  button.onclick = () => {
    const moment = button.dataset.moment;
    zoomReturn = moment === "crop";
    returnPlayer.seek(momentFrame(moment));
  };
}

// Keep below-the-fold clips off the initial critical path.
function loadOnApproach(root, load) {
  let loaded = false;
  const ensureLoaded = () => {
    if (loaded) return;
    loaded = true;
    load();
  };
  root.addEventListener("pointerdown", ensureLoaded, { once: true });
  root.addEventListener("focusin", ensureLoaded, { once: true });
  observeVisibility(
    root,
    (visible) => {
      if (visible) ensureLoaded();
    },
    "400px",
  );
}
loadOnApproach(realRoot, () => {
  const requested = new URLSearchParams(location.search).get("scene");
  const initial = realScenes.find((item) => item.dataset.scene === requested) ?? realScenes[0];
  showScene(initial, 48);
});
loadOnApproach(returnRoot, () => showLoop(returnScenes[0]));
document.addEventListener("visibilitychange", () => {
  updateGallery();
  if (document.hidden) {
    reel.pause();
    if (poseQueue) setPoseQueue(null);
    for (const player of [posePlayer, realPlayer, returnPlayer, detailPlayer]) player.pause();
  }
});
