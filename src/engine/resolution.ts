// Adapt only the 3D drawing buffer. HUD size and simulation frequency stay fixed.
const widths = [640, 800, 960, 1120, 1280, 1440, 1600, 1920];

export class FlightResolution {
  private index = 4;
  private frames = 0;
  private elapsed = 0;
  private fastWindows = 0;

  get width() {
    return widths[this.index];
  }

  update(dt: number, screenWidth: number) {
    // Ignore long interruptions, but include devices running below 10 fps.
    if (!(dt > 0 && dt < 0.5)) return this.width;
    this.elapsed += dt;
    this.frames++;
    if (this.elapsed < 1) return this.width;
    const fps = this.frames / this.elapsed;
    this.frames = 0;
    this.elapsed = 0;
    // Allow several stable windows before paying for a larger framebuffer.
    this.fastWindows = fps > 56 ? this.fastWindows + 1 : 0;
    if (fps < 43 && this.index > 0) this.index--;
    else if (this.fastWindows >= 4 && this.index < widths.length - 1 && this.width < screenWidth) {
      this.index++;
      this.fastWindows = 0;
    }
    return this.width;
  }
}
