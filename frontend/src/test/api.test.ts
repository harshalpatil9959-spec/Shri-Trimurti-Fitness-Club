import { describe, it, expect, afterEach, vi } from "vitest";
import { resolveApiBaseUrl, resolveSocketUrl } from "@/lib/api";

describe("API and Socket URL resolution", () => {
  const originalLocation = window.location;

  afterEach(() => {
    vi.unstubAllEnvs();
    Object.defineProperty(window, "location", {
      value: originalLocation,
      writable: true,
    });
  });

  function setMockOrigin(url: string) {
    const parsed = new URL(url);
    Object.defineProperty(window, "location", {
      value: {
        hostname: parsed.hostname,
        origin: parsed.origin,
      },
      writable: true,
    });
  }

  it("uses same-origin /api and production Render socket origin on production domain", () => {
    setMockOrigin("https://www.shritrimurtifitnessclub.in/book");
    vi.stubEnv("VITE_API_BASE_URL", "https://shri-trimurti-fitness-club-p9fx.onrender.com/api");

    expect(resolveApiBaseUrl()).toBe("/api");
    expect(resolveSocketUrl()).toBe("https://shri-trimurti-fitness-club-p9fx.onrender.com");
  });

  it("uses same-origin /api and fallback Render socket origin on Vercel preview without env", () => {
    setMockOrigin("https://shri-trimurti-git-main.vercel.app/book");
    vi.stubEnv("VITE_API_BASE_URL", "");

    expect(resolveApiBaseUrl()).toBe("/api");
    expect(resolveSocketUrl()).toBe("https://shri-trimurti-fitness-club-p9fx.onrender.com");
  });

  it("uses Vite /api proxy and local origin for sockets on localhost and mobile LAN IPs", () => {
    vi.stubEnv("VITE_API_BASE_URL", "http://localhost:5000/api");

    setMockOrigin("http://localhost:8080/book");
    expect(resolveApiBaseUrl()).toBe("/api");
    expect(resolveSocketUrl()).toBe("http://localhost:8080");

    setMockOrigin("http://192.168.1.42:8080/book");
    expect(resolveApiBaseUrl()).toBe("/api");
    expect(resolveSocketUrl()).toBe("http://192.168.1.42:8080");
  });
});
