const API_BASE = "https://sourodip2007-handwritten-digit-detection.hf.space";

export async function dataUrlToBlob(dataUrl) {
  const response = await fetch(dataUrl);
  return await response.blob();
}

export function sketchCanvasToPaperBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (!canvas) {
      reject(new Error("Drawing canvas not found."));
      return;
    }

    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = canvas.width;
    exportCanvas.height = canvas.height;

    const ctx = exportCanvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);

    // Invert white strokes into dark ink on white paper for the vision model.
    ctx.filter = "invert(1)";
    ctx.drawImage(canvas, 0, 0);
    ctx.filter = "none";

    exportCanvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("Failed to export drawing."));
      }
    }, "image/png");
  });
}

async function postImage(
  endpoint,
  fileOrBlob,
  filename = "capture.png",
  timeoutMs = 15000
) {
  const formData = new FormData();
  formData.append("file", fileOrBlob, filename);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${API_BASE}${endpoint}`, {
      method: "POST",
      body: formData,
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`API error: ${response.status}`);
    }

    return await response.json();
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error("API request timed out. Please try again.", {
        cause: error,
      });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function solveEquation(fileOrBlob, timeoutMs = 15000) {
  return postImage("/solve/equation", fileOrBlob, "equation.png", timeoutMs);
}

export function predictDigitSequence(fileOrBlob, timeoutMs = 15000) {
  return postImage("/predict/digits", fileOrBlob, "digits.png", timeoutMs);
}

