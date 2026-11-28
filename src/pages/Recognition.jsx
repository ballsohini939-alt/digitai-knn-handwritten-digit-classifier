import { useEffect, useRef, useState } from "react";

import {
  ArrowLeft,
  ArrowRight,
  Calculator,
  Camera,
  CameraOff,
  CheckCircle2,
  CircleHelp,
  Eraser,
  Fingerprint,
  History,
  Image as ImageIcon,
  MoreVertical,
  RotateCcw,
  Search,
  Sparkles,
  SwitchCamera,
  Trash2,
  X,
} from "lucide-react";

import DrawingCanvas from "../components/DrawingCanvas";

import {
  clearPredictionHistory,
  getPredictionHistory,
  savePrediction,
} from "../services/history";

import {
  dataUrlToBlob,
  predictDigitSequence,
  sketchCanvasToPaperBlob,
  solveEquation,
} from "../services/hfApi";

const DEFAULT_K = 5;

// Displays an actual 28 x 28 MNIST training image.
function NeighborThumbnail({ pixels }) {
  const thumbnailRef = useRef(null);

  useEffect(() => {
    const canvas = thumbnailRef.current;

    if (!canvas || !pixels || pixels.length !== 784) return;

    const context = canvas.getContext("2d");
    const imageData = context.createImageData(28, 28);

    for (let i = 0; i < 784; i++) {
      const value = pixels[i];
      const offset = i * 4;

      imageData.data[offset] = value;
      imageData.data[offset + 1] = value;
      imageData.data[offset + 2] = value;
      imageData.data[offset + 3] = 255;
    }

    context.putImageData(imageData, 0, 0);
  }, [pixels]);

  return (
    <canvas
      ref={thumbnailRef}
      width={28}
      height={28}
      className="neighbor-thumbnail"
      aria-label="MNIST neighbour image"
    />
  );
}

// Displays the image actually passed to KNN.
function ProcessedImagePreview({ pixels }) {
  const previewRef = useRef(null);

  useEffect(() => {
    const canvas = previewRef.current;

    if (!canvas || !pixels || pixels.length !== 784) return;

    const context = canvas.getContext("2d");
    const imageData = context.createImageData(28, 28);

    for (let i = 0; i < 784; i++) {
      const value = pixels[i];
      const offset = i * 4;

      imageData.data[offset] = value;
      imageData.data[offset + 1] = value;
      imageData.data[offset + 2] = value;
      imageData.data[offset + 3] = 255;
    }

    context.putImageData(imageData, 0, 0);
  }, [pixels]);

  return (
    <canvas
      ref={previewRef}
      width={28}
      height={28}
      className="processed-preview-canvas"
      aria-label="Preprocessed 28 by 28 MNIST image"
    />
  );
}

function formatEquationResult(data) {
  const recognized = data.recognized_equation || data.sympy_expression || "—";
  const rawSolution =
    data.solution_text ||
    (data.roots?.length ? `x = ${data.roots.join(", ")}` : "Solved");

  const isParseError =
    typeof rawSolution === "string" &&
    (rawSolution.includes("SymPy Parse Error") ||
      rawSolution.includes("SyntaxError"));

  if (!isParseError) {
    return {
      expression: recognized,
      answer: rawSolution,
      annotatedImage: data.annotated_image_base64 || null,
      mode: data.mode || null,
      isCorrect: data.is_correct,
      isError: false,
    };
  }

  // Fallback: strip leading zeros (e.g. "0189 + 82" -> "189 + 82") for simple arithmetic.
  const normalized = recognized
    .replace(/\s+/g, "")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-")
    .replace(/\b0+(\d+)/g, "$1");

  if (/^[0-9+\-*/().]+$/.test(normalized)) {
    try {
      const value = Function(`"use strict"; return (${normalized});`)();
      if (typeof value === "number" && Number.isFinite(value)) {
        return {
          expression: recognized,
          answer: String(Number(value.toFixed(4))),
          annotatedImage: data.annotated_image_base64 || null,
          mode: "arithmetic",
          isCorrect: null,
          isError: false,
        };
      }
    } catch {
      // Fall through to friendly error state.
    }
  }

  return {
    expression: recognized,
    answer: "Could not parse equation — try centering it clearly.",
    annotatedImage: data.annotated_image_base64 || null,
    mode: data.mode || null,
    isCorrect: null,
    isError: true,
  };
}

function formatHistoryTime(isoString) {
  if (!isoString) return "";
  try {
    return new Date(isoString).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function Recognition() {
  const canvasRef = useRef(null);
  const videoRef = useRef(null);
  const cameraContainerRef = useRef(null);
  const reticleRef = useRef(null);
  const cameraStreamRef = useRef(null);
  const fileInputRef = useRef(null);

  // Single digit prediction state.
  const [result, setResult] = useState(null);
  const [predicting, setPredicting] = useState(false);
  const [message, setMessage] = useState("");
  const [processedPixels, setProcessedPixels] = useState(null);
  const [hasDrawing, setHasDrawing] = useState(false);

  // Expression recognition state.
  const [expressionPreviews, setExpressionPreviews] = useState([]);
  const [expressionResult, setExpressionResult] = useState(null);

  // Input and task modes.
  const [activeMode, setActiveMode] = useState("sketch");
  const [taskMode, setTaskMode] = useState("single");

  // Camera state.
  const [cameraStarted, setCameraStarted] = useState(false);
  const [cameraError, setCameraError] = useState("");
  const [capturedImage, setCapturedImage] = useState(null);
  const [facingMode, setFacingMode] = useState("environment");
  const [livePrediction, setLivePrediction] = useState(null);

  // Mobile Lens bottom sheet state ("result" | "history" | "info" | null).
  const [mobileSheet, setMobileSheet] = useState(null);
  const [historyItems, setHistoryItems] = useState(() => getPredictionHistory());
  const [sheetDragY, setSheetDragY] = useState(0);
  const [sheetDragging, setSheetDragging] = useState(false);
  const sheetDragStartYRef = useRef(null);

  function handleSheetDragStart(event) {
    if (event.target.closest("button")) return;
    sheetDragStartYRef.current = event.clientY;
    setSheetDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handleSheetDragMove(event) {
    if (!sheetDragging || sheetDragStartYRef.current === null) return;
    const deltaY = event.clientY - sheetDragStartYRef.current;
    setSheetDragY(deltaY > 0 ? deltaY : deltaY * 0.15);
  }

  function handleSheetDragEnd() {
    if (!sheetDragging) return;
    setSheetDragging(false);
    sheetDragStartYRef.current = null;
    if (sheetDragY > 100) {
      setMobileSheet(null);
    }
    setSheetDragY(0);
  }

  function isMobileViewport() {
    return (
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 760px)").matches
    );
  }

  function clearOutputs() {
    setResult(null);
    setMessage("");
    setProcessedPixels(null);
    setExpressionPreviews([]);
    setExpressionResult(null);
  }

  function switchToSketch(nextTask = taskMode) {
    stopCamera();
    setActiveMode("sketch");
    setTaskMode(nextTask);
    setCameraError("");
    setMobileSheet(null);
    clearOutputs();
  }

  // Clear results when switching recognition tasks.
  function changeTaskMode(mode) {
    setTaskMode(mode);
    setMobileSheet(null);
    clearOutputs();
  }

  // Open the device camera.
  async function startCamera(requestedFacing = facingMode) {
    setActiveMode("camera");
    setCameraError("");
    setMessage("");
    setCapturedImage(null);
    setMobileSheet(null);
    clearOutputs();

    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        "Camera access is not supported. Use HTTPS or localhost."
      );
      return;
    }

    if (cameraStreamRef.current && requestedFacing === facingMode) {
      setCameraStarted(true);
      return;
    }

    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((track) => track.stop());
      cameraStreamRef.current = null;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: requestedFacing },
        },
        audio: false,
      });

      cameraStreamRef.current = stream;
      setFacingMode(requestedFacing);
      setCameraStarted(true);
    } catch (error) {
      console.error("Camera error:", error);

      setCameraStarted(false);

      if (error.name === "NotAllowedError") {
        setCameraError(
          "Camera permission was denied. Please allow camera access."
        );
      } else if (error.name === "NotFoundError") {
        setCameraError("No camera was found on this device.");
      } else {
        setCameraError(
          "Unable to access the camera. Please check your device."
        );
      }
    }
  }

  // Stop the active camera stream.
  function stopCamera() {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((track) => {
        track.stop();
      });

      cameraStreamRef.current = null;
    }

    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }

    setCameraStarted(false);
    setCapturedImage(null);
  }

  function flipCamera() {
    const nextFacing = facingMode === "environment" ? "user" : "environment";
    startCamera(nextFacing);
  }

  function retakeCameraPhoto() {
    setCapturedImage(null);
    setCameraError("");
    setMessage("");
    setResult(null);
    setProcessedPixels(null);
    setMobileSheet(null);
  }

  // Capture the current camera frame and return its data URL.
  function captureFrameDataUrl() {
    const video = videoRef.current;

    if (!video || !video.videoWidth) {
      setCameraError("Camera is not ready yet.");
      return null;
    }

    const captureCanvas = document.createElement("canvas");

    captureCanvas.width = video.videoWidth;
    captureCanvas.height = video.videoHeight;

    const context = captureCanvas.getContext("2d");

    context.drawImage(
      video,
      0,
      0,
      captureCanvas.width,
      captureCanvas.height
    );

    return captureCanvas.toDataURL("image/png");
  }

  function capturePhoto() {
    const dataUrl = captureFrameDataUrl();
    if (!dataUrl) return;

    setCapturedImage(dataUrl);
    setCameraError("");
    setResult(null);
    setProcessedPixels(null);
  }

  // Shared prediction flow for any captured or uploaded image.
  async function runCameraImagePrediction(imageSource) {
    if (!imageSource) {
      setCameraError("Please capture a photo first.");
      return;
    }

    setCameraError("");
    setMessage("");
    setPredicting(true);
    setResult(null);
    setProcessedPixels(null);
    setExpressionResult(null);
    setExpressionPreviews([]);

    try {
      setMessage("Preparing your camera image...");

      const image = new Image();
      image.src = imageSource;

      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () =>
          reject(new Error("Unable to load the captured photo."));
      });

      const photoCanvas = document.createElement("canvas");

      photoCanvas.width = image.naturalWidth;
      photoCanvas.height = image.naturalHeight;

      const context = photoCanvas.getContext("2d", {
        willReadFrequently: true,
      });

      context.drawImage(image, 0, 0);

      if (taskMode === "expression") {
        setMessage("Solving equation...");
        const imageBlob = await dataUrlToBlob(imageSource);
        const data = await solveEquation(imageBlob);

        setExpressionResult(formatEquationResult(data));
        setMessage("");

        if (isMobileViewport()) {
          setMobileSheet("result");
        }
        return;
      }

      setMessage("Recognizing digits...");
      const imageBlob = await dataUrlToBlob(imageSource);
      const data = await predictDigitSequence(imageBlob);

      const primaryDigit =
        data.sequence && data.sequence.length > 0
          ? data.sequence
          : data.digits?.length
          ? data.digits.join("")
          : "?";

      const resultData = {
        digit: primaryDigit,
        sequence: data.sequence || primaryDigit,
        count: data.count ?? (data.digits?.length || 1),
        annotatedImage: data.annotated_image_base64 || null,
        votes: data.votes || [],
        neighbors: data.neighbors || [],
        mode: "api",
        k: data.k || DEFAULT_K,
      };

      if (data.input_pixels?.length === 784) {
        setProcessedPixels(data.input_pixels);
      }

      const updatedHistory = savePrediction({
        id: Date.now(),
        digit: resultData.digit,
        votes: [],
        image: null,
        mode: "camera",
        k: DEFAULT_K,
        createdAt: new Date().toISOString(),
      });

      setHistoryItems(updatedHistory);
      setResult(resultData);
      setMessage("");

      if (isMobileViewport()) {
        setMobileSheet("result");
      }
      return;
    } catch (error) {
      console.error("Camera prediction error:", error);

      setCameraError(
        error.message || "Camera prediction failed. Please try again."
      );
      setMessage("");
    } finally {
      setPredicting(false);
    }
  }

  async function handleCameraPrediction() {
    await runCameraImagePrediction(capturedImage);
  }

  async function handleImageUpload(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result;
      if (typeof dataUrl !== "string") return;
      setCapturedImage(dataUrl);
      await runCameraImagePrediction(dataUrl);
    };
    reader.readAsDataURL(file);
  }

  // Attach the active stream to the video element.
  useEffect(() => {
    if (
      cameraStarted &&
      activeMode === "camera" &&
      videoRef.current &&
      cameraStreamRef.current
    ) {
      videoRef.current.srcObject = cameraStreamRef.current;

      videoRef.current.play().catch((error) => {
        console.error("Video playback error:", error);
        setCameraError("Unable to display the camera preview.");
      });
    }
  }, [cameraStarted, activeMode, capturedImage]);

  // Release camera resources when the component unmounts.
  useEffect(() => {
    return () => {
      cameraStreamRef.current?.getTracks().forEach((track) => {
        track.stop();
      });
    };
  }, []);

  // Real-time Google Lens AR detections cropped strictly to the reticle region.
  const [liveDetections, setLiveDetections] = useState([]);

  function getReticleVideoMapping() {
    const container = cameraContainerRef.current;
    const video = videoRef.current;
    if (!container || !video || !video.videoWidth || !video.videoHeight) {
      return null;
    }

    const cRect = container.getBoundingClientRect();
    if (!cRect.width || !cRect.height) return null;

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const objectFit = getComputedStyle(video).objectFit || "contain";
    const scale =
      objectFit === "cover"
        ? Math.max(cRect.width / vw, cRect.height / vh)
        : Math.min(cRect.width / vw, cRect.height / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const offsetX = (cRect.width - drawW) / 2;
    const offsetY = (cRect.height - drawH) / 2;

    // Use visible reticle box on mobile, or centered 88% box on desktop
    let rx, ry, rw, rh;
    const rEl = reticleRef.current;
    const rRect = rEl ? rEl.getBoundingClientRect() : null;
    if (rRect && rRect.width > 20 && rRect.height > 20) {
      rx = rRect.left - cRect.left;
      ry = rRect.top - cRect.top;
      rw = rRect.width;
      rh = rRect.height;
    } else {
      rw = cRect.width * 0.88;
      rh = cRect.height * 0.88;
      rx = (cRect.width - rw) / 2;
      ry = (cRect.height - rh) / 2;
    }

    // Map preview reticle box to source <video> coordinates
    const sx = Math.max(0, (rx - offsetX) / scale);
    const sy = Math.max(0, (ry - offsetY) / scale);
    const sw = Math.min(vw - sx, rw / scale);
    const sh = Math.min(vh - sy, rh / scale);

    if (sw < 20 || sh < 20) return null;
    return { rx, ry, rw, rh, sx, sy, sw, sh };
  }

  // Real-time Google Lens AR scanning via Hugging Face API inside the reticle box.
  useEffect(() => {
    if (activeMode !== "camera" || !cameraStarted || capturedImage) {
      return;
    }

    let cancelled = false;
    let timerId = null;

    async function scanFrame() {
      const video = videoRef.current;
      const map = getReticleVideoMapping();
      if (!video || !map || cancelled) {
        if (!cancelled) timerId = setTimeout(scanFrame, 500);
        return;
      }

      try {
        const targetW = Math.min(360, Math.round(map.sw));
        const targetH = Math.max(1, Math.round(targetW * (map.sh / map.sw)));

        const scanCanvas = document.createElement("canvas");
        scanCanvas.width = targetW;
        scanCanvas.height = targetH;
        const ctx = scanCanvas.getContext("2d");
        ctx.drawImage(
          video,
          map.sx,
          map.sy,
          map.sw,
          map.sh,
          0,
          0,
          targetW,
          targetH
        );

        const frameBlob = await new Promise((resolve) =>
          scanCanvas.toBlob(resolve, "image/jpeg", 0.80)
        );
        if (!frameBlob || cancelled) {
          if (!cancelled) timerId = setTimeout(scanFrame, 550);
          return;
        }

        const data =
          taskMode === "expression"
            ? await solveEquation(frameBlob, 4500)
            : await predictDigitSequence(frameBlob, 4500);

        if (cancelled) return;

        // Filter out full-frame border edges and excessive room clutter while keeping large centered digits
        const rawDetections = Array.isArray(data.detections) ? data.detections : [];
        const validDetections = rawDetections.filter((det) => {
          const [bx, by, bw, bh] = det.box || [0, 0, 0, 0];
          const touchesBorder =
            bx <= 1 || by <= 1 || bx + bw >= targetW - 1 || by + bh >= targetH - 1;
          const tooHuge = bw > targetW * 0.90 || bh > targetH * 0.92;
          return bw > 4 && bh > 8 && !tooHuge && !(touchesBorder && (bw > targetW * 0.65 || bh > targetH * 0.75));
        });

        if (validDetections.length === 0 || validDetections.length > 15) {
          setLiveDetections([]);
          setLivePrediction(null);
        } else {
          const scaleX = map.rw / targetW;
          const scaleY = map.rh / targetH;
          const mapped = validDetections.map((det) => {
            const [bx, by, bw, bh] = det.box;
            return {
              left: map.rx + bx * scaleX,
              top: map.ry + by * scaleY,
              width: bw * scaleX,
              height: bh * scaleY,
              label: det.label,
            };
          });

          setLiveDetections(mapped);

          if (taskMode === "expression") {
            const expr = data.recognized_equation || data.sympy_expression || "";
            const isValidParse = data.mode && data.mode !== "error";
            if (expr && isValidParse) {
              const ans =
                data.solution_text ||
                (data.roots?.length ? `x = ${data.roots.join(", ")}` : "");
              setLivePrediction({
                type: "expression",
                expression: expr,
                answer: ans.replace(/^Evaluated:\s*/i, ""),
              });
            } else {
              setLivePrediction(null);
            }
          } else {
            const seq = validDetections.map((d) => d.label).join("");
            const topConf = data.votes?.[0]?.percentage ?? null;
            setLivePrediction({
              type: "sequence",
              digit: seq,
              confidence: topConf !== null ? Math.round(topConf) : null,
            });
          }
        }
      } catch {
        if (!cancelled) {
          setLiveDetections([]);
          setLivePrediction(null);
        }
      } finally {
        if (!cancelled) {
          timerId = setTimeout(scanFrame, 550);
        }
      }
    }

    timerId = setTimeout(scanFrame, 350);
    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [activeMode, cameraStarted, capturedImage, taskMode]);

  // Close mobile sheet on Escape key.
  useEffect(() => {
    if (!mobileSheet) return;
    function onKeyDown(event) {
      if (event.key === "Escape") {
        setMobileSheet(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileSheet]);

  // Single-digit sketch prediction via Hugging Face Space API.
  async function handlePrediction() {
    if (!canvasRef.current?.hasDrawing()) {
      setMessage("Please draw a digit before starting a prediction.");
      setResult(null);
      return;
    }

    setMessage("Recognizing digit via Hugging Face API...");
    setPredicting(true);
    setResult(null);
    setProcessedPixels(null);
    setExpressionResult(null);
    setExpressionPreviews([]);

    try {
      const canvas = canvasRef.current.getCanvas();
      const imageBlob = await sketchCanvasToPaperBlob(canvas);
      const data = await predictDigitSequence(imageBlob);

      if (!data.digits?.length) {
        setMessage("Could not detect a digit. Try drawing more clearly.");
        return;
      }

      const predictedDigit =
        data.digits.length === 1
          ? data.digits[0]
          : data.sequence || String(data.digits[0]);
      const inputPixels =
        data.input_pixels?.length === 784 ? data.input_pixels : null;

      setProcessedPixels(inputPixels);

      const resultData = {
        digit: predictedDigit,
        sequence: data.sequence || String(predictedDigit),
        count: data.count ?? data.digits.length,
        annotatedImage: data.annotated_image_base64 || null,
        votes: data.votes || [],
        neighbors: data.neighbors || [],
        mode: "api",
        k: data.k || DEFAULT_K,
      };

      const updatedHistory = savePrediction({
        id: Date.now(),
        digit: resultData.digit,
        votes: resultData.votes,
        image: inputPixels || [],
        mode: "api",
        k: resultData.k,
        createdAt: new Date().toISOString(),
      });

      setHistoryItems(updatedHistory);
      setResult(resultData);
      setMessage("");

      if (isMobileViewport()) {
        setMobileSheet("result");
      }
    } catch (error) {
      console.error("API prediction error:", error);

      setMessage(
        error.message || "Prediction failed. Please try again."
      );
    } finally {
      setPredicting(false);
    }
  }

  // Equation & expression solving via HF Space API.
  async function handleExpressionSegmentation() {
    if (!canvasRef.current?.hasDrawing()) {
      setMessage("Please draw an expression or equation before evaluating it.");
      setExpressionResult(null);
      setExpressionPreviews([]);
      return;
    }

    setPredicting(true);
    setMessage("Solving equation...");
    setResult(null);
    setProcessedPixels(null);
    setExpressionResult(null);
    setExpressionPreviews([]);

    try {
      const canvas = canvasRef.current.getCanvas();
      const imageBlob = await sketchCanvasToPaperBlob(canvas);
      const data = await solveEquation(imageBlob);

      setExpressionResult(formatEquationResult(data));

      setMessage("");

      if (isMobileViewport()) {
        setMobileSheet("result");
      }
    } catch (error) {
      console.error("Equation solve error:", error);

      setMessage(
        error.message || "Equation solving failed. Please try again."
      );
    } finally {
      setPredicting(false);
    }
  }

  // Mobile Google Lens shutter action.
  async function handleMobileShutter() {
    if (activeMode === "camera") {
      if (!cameraStarted) {
        await startCamera();
        return;
      }

      if (capturedImage) {
        await runCameraImagePrediction(capturedImage);
        return;
      }

      const dataUrl = captureFrameDataUrl();
      if (!dataUrl) return;
      setCapturedImage(dataUrl);
      await runCameraImagePrediction(dataUrl);
      return;
    }

    if (taskMode === "expression") {
      await handleExpressionSegmentation();
    } else {
      await handlePrediction();
    }
  }

  // Clear the displayed prediction and expression output.
  function handleClear() {
    canvasRef.current?.clear();
    setMobileSheet(null);
    clearOutputs();
  }

  // Undo the latest stroke and clear stale outputs.
  function handleUndo() {
    canvasRef.current?.undo();
    clearOutputs();
  }

  function handleClearHistory() {
    clearPredictionHistory();
    setHistoryItems([]);
  }

  const sortedVotes = result
    ? result.votes
        .filter((vote) => vote.count > 0)
        .sort((a, b) => b.count - a.count)
    : [];

  return (
    <div
      className={`page-content recognition-page ${
        activeMode === "camera" ? "mode-camera" : "mode-sketch"
      }`}
    >
      {/* Desktop / Web Studio Header */}
      <header className="recognition-heading">
        <div className="heading-copy">
          <h1>
            Recognition <span>Studio</span>
          </h1>
          <p>
            Draw or capture handwriting and classify digits with KNN via API.
          </p>
        </div>

        <div
          className="studio-toolbar"
          role="toolbar"
          aria-label="Recognition workspace controls"
        >
          <div
            className="segmented-control"
            role="tablist"
            aria-label="Input source"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === "sketch"}
              className={`segmented-option ${
                activeMode === "sketch" ? "active" : ""
              }`}
              onClick={() => switchToSketch(taskMode)}
            >
              <Fingerprint size={16} aria-hidden="true" />
              <span>Sketch</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeMode === "camera"}
              className={`segmented-option ${
                activeMode === "camera" ? "active" : ""
              }`}
              onClick={() => startCamera()}
            >
              <Camera size={16} aria-hidden="true" />
              <span>Live Camera</span>
            </button>
          </div>

          <div
            className="segmented-control"
            role="tablist"
            aria-label="Recognition task"
          >
            <button
              type="button"
              role="tab"
              aria-selected={taskMode === "single"}
              className={`segmented-option ${
                taskMode === "single" ? "active" : ""
              }`}
              onClick={() => changeTaskMode("single")}
            >
              <span>Single Digit</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={taskMode === "expression"}
              className={`segmented-option ${
                taskMode === "expression" ? "active" : ""
              }`}
              onClick={() => changeTaskMode("expression")}
              title="Recognize a handwritten arithmetic expression."
            >
              <span>Expression</span>
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Google Lens Top Overlay Bar */}
      <header className="lens-topbar">
        <div className="lens-topbar-group">
          {activeMode === "camera" ? (
            <>
              <button
                type="button"
                className="lens-icon-btn"
                onClick={
                  capturedImage
                    ? retakeCameraPhoto
                    : () => switchToSketch("single")
                }
                aria-label={
                  capturedImage ? "Retake photo" : "Switch to sketch"
                }
              >
                <ArrowLeft size={21} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="lens-icon-btn"
                onClick={flipCamera}
                aria-label="Switch camera"
              >
                <SwitchCamera size={20} aria-hidden="true" />
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="lens-icon-btn"
                onClick={handleUndo}
                disabled={!hasDrawing || predicting}
                aria-label="Undo last stroke"
              >
                <RotateCcw size={20} aria-hidden="true" />
              </button>

              <button
                type="button"
                className="lens-icon-btn"
                onClick={handleClear}
                disabled={!hasDrawing || predicting}
                aria-label="Clear drawing"
              >
                <Eraser size={20} aria-hidden="true" />
              </button>
            </>
          )}
        </div>

        <div className="lens-brand" aria-label="Digit Lens">
          <strong>Digit</strong> <span>Lens</span>
        </div>

        <div className="lens-topbar-group">
          <button
            type="button"
            className="lens-icon-btn"
            onClick={() => setMobileSheet("history")}
            aria-label="Prediction history"
          >
            <History size={20} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="lens-icon-btn"
            onClick={() => setMobileSheet("info")}
            aria-label="Studio guide"
          >
            <MoreVertical size={20} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* Live Camera Mode */}
      {activeMode === "camera" ? (
        <section className="camera-studio-layout">
          <div className="camera-studio">
            <div className="camera-studio-heading">
              <div>
                <h2>Live Camera</h2>
                <p>Center one handwritten digit in the frame and capture.</p>
              </div>

              <span className="camera-status-text">
                {cameraStarted ? "Active" : "Inactive"}
              </span>
            </div>

            <div className="camera-preview-container" ref={cameraContainerRef}>
              {capturedImage ? (
                <img
                  src={capturedImage}
                  alt="Captured handwritten digit"
                  className="camera-captured-image"
                />
              ) : cameraStarted ? (
                <video
                  ref={videoRef}
                  className="camera-video"
                  autoPlay
                  playsInline
                  muted
                />
              ) : (
                <div className="camera-placeholder">
                  <CameraOff size={40} aria-hidden="true" />
                  <strong>Camera preview</strong>
                  <span>Enable camera access to scan a digit.</span>
                  <button
                    type="button"
                    className="lens-enable-camera-btn"
                    onClick={() => startCamera()}
                  >
                    Open Camera
                  </button>
                </div>
              )}

              {/* Google Lens Corner Reticle (mobile) */}
              <div className="lens-reticle" ref={reticleRef} aria-hidden="true">
                <span className="reticle-corner tl" />
                <span className="reticle-corner tr" />
                <span className="reticle-corner bl" />
                <span className="reticle-corner br" />
              </div>

              {/* Google Lens Live AR Overlay Badges directly over detected regions */}
              {activeMode === "camera" &&
                cameraStarted &&
                !capturedImage &&
                liveDetections.length > 0 && (
                  <div className="lens-ar-layer" aria-hidden="true">
                    {liveDetections.map((det, idx) => (
                      <div
                        key={`${idx}-${det.label}`}
                        className="lens-ar-box"
                        style={{
                          left: `${det.left}px`,
                          top: `${det.top}px`,
                          width: `${Math.max(18, det.width)}px`,
                          height: `${Math.max(18, det.height)}px`,
                        }}
                      >
                        <span className="lens-ar-pill">{det.label}</span>
                      </div>
                    ))}
                  </div>
                )}

              {activeMode === "camera" &&
                cameraStarted &&
                !capturedImage &&
                livePrediction && (
                <div className="lens-live-chip" aria-live="polite">
                  {livePrediction.type === "expression" ? (
                    <>
                      <span>{livePrediction.expression}</span>
                      <strong>{livePrediction.answer}</strong>
                    </>
                  ) : (
                    <>
                      <span>
                        {String(livePrediction.digit).length > 1
                          ? "Detected"
                          : "Digit"}
                      </span>
                      <strong>{livePrediction.digit}</strong>
                      {String(livePrediction.digit).length === 1 &&
                        livePrediction.confidence !== null && (
                          <small>{livePrediction.confidence}%</small>
                        )}
                    </>
                  )}
                </div>
              )}
            </div>

            {cameraError && (
              <div className="recognition-message web-only-inline" role="alert">
                <CircleHelp size={16} aria-hidden="true" />
                {cameraError}
              </div>
            )}

            {message && (
              <div className="recognition-message web-only-inline" role="status">
                <CircleHelp size={16} aria-hidden="true" />
                {message}
              </div>
            )}

            <div className="camera-controls">
              {!cameraStarted ? (
                <button
                  type="button"
                  className="predict-button"
                  onClick={() => startCamera()}
                >
                  <Camera size={18} aria-hidden="true" />
                  Open Camera
                </button>
              ) : capturedImage ? (
                <>
                  <button
                    type="button"
                    className="predict-button"
                    onClick={handleCameraPrediction}
                    disabled={predicting}
                  >
                    {predicting ? (
                      <>
                        <span className="loading-spinner" aria-hidden="true" />
                        Processing...
                      </>
                    ) : (
                      <>
                        <Sparkles size={18} aria-hidden="true" />
                        {taskMode === "expression"
                          ? "Evaluate Expression"
                          : "Predict Digit"}
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    className="canvas-action"
                    onClick={retakeCameraPhoto}
                    disabled={predicting}
                  >
                    Retake
                  </button>

                  <button
                    type="button"
                    className="canvas-action clear-action"
                    onClick={() => switchToSketch("single")}
                    disabled={predicting}
                  >
                    Close Camera
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="predict-button"
                    onClick={capturePhoto}
                  >
                    <Camera size={18} aria-hidden="true" />
                    Capture Photo
                  </button>

                  <button
                    type="button"
                    className="canvas-action clear-action"
                    onClick={() => switchToSketch("single")}
                  >
                    Close Camera
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Desktop Camera Output Panel */}
          <div className="recognition-output">
            <div className="result-card">
              <div className="result-heading">
                <div>
                  <h3>
                    {taskMode === "expression"
                      ? "Expression result"
                      : "Prediction result"}
                  </h3>
                  <p>
                    {taskMode === "expression"
                      ? "Segmented symbols and evaluated answer"
                      : "Camera classification and 28 × 28 normalized input"}
                  </p>
                </div>
              </div>

              {predicting ? (
                <div className="result-empty">
                  <div className="loading-spinner large-spinner" />
                  <strong>Analyzing camera frame</strong>
                  <span>
                    {taskMode === "expression"
                      ? "Segmenting symbols and evaluating expression..."
                      : "Thresholding and comparing with 5,000 MNIST samples."}
                  </span>
                </div>
              ) : taskMode === "expression" ? (
                expressionResult || expressionPreviews.length > 0 || (!capturedImage && livePrediction?.type === "expression") ? (
                  <div className="expression-output-stack">
                    {(expressionResult || (!capturedImage && livePrediction?.type === "expression")) && (
                      <div className="expression-result-card">
                        <p className="expression-result-label">
                          {expressionResult ? "Recognized Equation" : "Live Equation"}
                        </p>
                        <h2>
                          {expressionResult
                            ? expressionResult.expression
                            : livePrediction.expression}
                        </h2>
                        <div
                          className={`expression-answer ${
                            expressionResult?.isError ? "is-error" : ""
                          }`}
                        >
                          <span>Result</span>
                          <strong>
                            {expressionResult
                              ? expressionResult.answer
                              : livePrediction.answer}
                          </strong>
                        </div>
                        {expressionResult?.annotatedImage && (
                          <div className="annotated-preview-wrap">
                            <img
                              src={expressionResult.annotatedImage}
                              alt="Detected equation symbols"
                              className="annotated-preview-img"
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {expressionPreviews.length > 0 && (
                      <div className="expression-previews">
                        <h4>Extracted Symbols</h4>
                        <div className="expression-preview-list">
                          {expressionPreviews.map((symbol, index) => (
                            <div
                              key={index}
                              className="expression-preview-item"
                            >
                              <img
                                src={symbol.preview}
                                alt={`Extracted symbol ${index + 1}`}
                                width="72"
                                height="72"
                              />
                              <p>Symbol {index + 1}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="result-empty">
                    <div className="result-empty-icon">
                      <Calculator size={24} aria-hidden="true" />
                    </div>
                    <strong>Ready to scan expression</strong>
                    <span>
                      Capture a handwritten expression (e.g. 3 + 5) to segment
                      symbols and compute the answer.
                    </span>
                  </div>
                )
              ) : result || (!capturedImage && livePrediction?.type === "single") ? (
                <div className="result-summary-stack">
                  <div className="result-summary-grid">
                    <div className="result-digit">
                      <span>
                        {result
                          ? result.count > 1
                            ? "Digit sequence"
                            : "Predicted digit"
                          : "Live digit"}
                      </span>
                      <strong>
                        {result ? result.digit : livePrediction.digit}
                      </strong>
                    </div>

                    {result?.annotatedImage ? (
                      <div className="annotated-preview-wrap">
                        <img
                          src={result.annotatedImage}
                          alt="Detected digits"
                          className="annotated-preview-img"
                        />
                      </div>
                    ) : result ? (
                      <div className="processed-inline-box">
                        <span className="processed-inline-label">
                          KNN input (28 × 28)
                        </span>
                        <div className="processed-preview-stage compact">
                          <ProcessedImagePreview pixels={processedPixels} />
                        </div>
                      </div>
                    ) : (
                      <div className="processed-inline-box">
                        <span className="processed-inline-label">
                          Live confidence
                        </span>
                        <strong style={{ fontSize: "24px", color: "var(--purple-bright)" }}>
                          {livePrediction.confidence ?? "—"}%
                        </strong>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="result-empty">
                  <div className="result-empty-icon">
                    <Camera size={24} aria-hidden="true" />
                  </div>
                  <strong>Ready to capture</strong>
                  <span>
                    Capture a handwritten digit to see the KNN prediction and
                    normalized input.
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>
      ) : (
        /* Sketch Mode */
        <div className="recognition-layout">
          <section className="recognition-main">
            {taskMode === "expression" && (
              <div className="expression-hint-bar">
                <span>
                  Draw 3 separate symbols left-to-right: digit, operator, digit
                </span>
                <div className="supported-operators" aria-label="Supported operators">
                  <span>+</span>
                  <span>−</span>
                  <span>×</span>
                  <span>÷</span>
                </div>
              </div>
            )}

            <div className="lens-canvas-stage">
              <div className="lens-canvas-frame">
                <DrawingCanvas
                  ref={canvasRef}
                  onDrawingChange={setHasDrawing}
                  subtitle={
                    taskMode === "expression"
                      ? "Draw digit, operator (+ − × ÷), and digit"
                      : "Write a single digit between 0 and 9"
                  }
                  placeholderSymbol={taskMode === "expression" ? "3+5" : "8"}
                  placeholderText={
                    taskMode === "expression"
                      ? "Draw expression here"
                      : "Draw your digit here"
                  }
                />

                {/* Google Lens Corner Reticle (mobile) */}
                <div className="lens-reticle" aria-hidden="true">
                  <span className="reticle-corner tl" />
                  <span className="reticle-corner tr" />
                  <span className="reticle-corner bl" />
                  <span className="reticle-corner br" />
                </div>
              </div>
            </div>

            {message && (
              <div className="recognition-message web-only-inline" role="status">
                <CircleHelp size={16} aria-hidden="true" />
                {message}
              </div>
            )}

            <button
              type="button"
              className="predict-button web-predict-cta"
              onClick={
                taskMode === "expression"
                  ? handleExpressionSegmentation
                  : handlePrediction
              }
              disabled={predicting}
            >
              {predicting ? (
                <>
                  <span className="loading-spinner" aria-hidden="true" />
                  {taskMode === "expression"
                    ? "Evaluating Expression..."
                    : "Processing..."}
                </>
              ) : (
                <>
                  <Sparkles size={17} aria-hidden="true" />
                  {taskMode === "expression"
                    ? "Evaluate Expression"
                    : "Predict Digit"}
                  <ArrowRight size={17} aria-hidden="true" />
                </>
              )}
            </button>
          </section>

          {/* Desktop Output Column */}
          <aside className="recognition-output">
            {taskMode === "expression" ? (
              <div className="result-card">
                <div className="result-heading">
                  <div>
                    <h3>Expression result</h3>
                    <p>Segmented symbols and evaluated answer</p>
                  </div>
                </div>

                {predicting ? (
                  <div className="result-empty">
                    <div className="loading-spinner large-spinner" />
                    <strong>Evaluating expression</strong>
                    <span>Segmenting symbols and recognizing digits...</span>
                  </div>
                ) : expressionResult || expressionPreviews.length > 0 ? (
                  <div className="expression-output-stack">
                    {expressionResult && (
                      <div className="expression-result-card">
                        <p className="expression-result-label">
                          Recognized Equation
                        </p>
                        <h2>{expressionResult.expression}</h2>
                        <div className="expression-answer">
                          <span>Result</span>
                          <strong>{expressionResult.answer}</strong>
                        </div>
                        {expressionResult.annotatedImage && (
                          <div className="annotated-preview-wrap">
                            <img
                              src={expressionResult.annotatedImage}
                              alt="Detected equation symbols"
                              className="annotated-preview-img"
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {expressionPreviews.length > 0 && (
                      <div className="expression-previews">
                        <h4>Extracted Symbols</h4>
                        <div className="expression-preview-list">
                          {expressionPreviews.map((symbol, index) => (
                            <div
                              key={index}
                              className="expression-preview-item"
                            >
                              <img
                                src={symbol.preview}
                                alt={`Extracted symbol ${index + 1}`}
                                width="72"
                                height="72"
                              />
                              <p>Symbol {index + 1}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="result-empty">
                    <div className="result-empty-icon">
                      <Calculator size={24} aria-hidden="true" />
                    </div>
                    <strong>No expression evaluated yet</strong>
                    <span>
                      Draw two single digits with +, −, ×, or ÷ between them and
                      click Evaluate Expression.
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="result-card">
                <div className="result-heading">
                  <div>
                    <h3>Prediction result</h3>
                    <p>KNN classification, 28 × 28 input, and nearest matches</p>
                  </div>
                </div>

                {predicting ? (
                  <div className="result-empty">
                    <div className="loading-spinner large-spinner" />
                    <strong>Analyzing your handwriting</strong>
                    <span>
                      Comparing your drawing against MNIST via Hugging Face API.
                    </span>
                  </div>
                ) : result ? (
                  <>
                    <div className="result-content-efficient">
                      <div className="result-digit">
                        <span>
                          {String(result.digit).length > 1
                            ? "Sequence"
                            : "Predicted"}
                        </span>
                        <strong
                          style={
                            String(result.digit).length > 2
                              ? {
                                  fontSize: `${Math.max(
                                    18,
                                    Math.round(54 / (String(result.digit).length * 0.55))
                                  )}px`,
                                }
                              : undefined
                          }
                        >
                          {result.digit}
                        </strong>
                      </div>

                      {result.count > 1 && result.annotatedImage ? (
                        <div
                          className="annotated-preview-wrap"
                          style={{ gridColumn: "span 2" }}
                        >
                          <img
                            src={result.annotatedImage}
                            alt="Detected digit sequence"
                            className="annotated-preview-img"
                          />
                        </div>
                      ) : (
                        <>
                          <div className="result-votes">
                            <div className="vote-title">
                              <strong>Neighbor votes</strong>
                              <span>Top {result.k} matches</span>
                            </div>

                            {sortedVotes.map((vote) => (
                              <div className="vote-row" key={vote.digit}>
                                <span className="vote-digit">{vote.digit}</span>
                                <div className="vote-track">
                                  <div
                                    className={`vote-fill ${
                                      vote.digit === result.digit ? "winner" : ""
                                    }`}
                                    style={{ width: `${vote.percentage}%` }}
                                  />
                                </div>
                                <span className="vote-value">
                                  {Math.round(vote.percentage)}%
                                </span>
                              </div>
                            ))}
                          </div>

                          <div className="processed-inline-box">
                            <span className="processed-inline-label">
                              28 × 28 input
                            </span>
                            <div className="processed-preview-stage compact">
                              <ProcessedImagePreview pixels={processedPixels} />
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    <div className="neighbor-gallery">
                      <div className="neighbor-gallery-heading">
                        <strong>
                          Nearest {result.k} MNIST training matches
                        </strong>
                        <span>
                          {result.mode === "api"
                            ? "Ranked by cosine distance (HF API)"
                            : "Ranked by pixel distance"}
                        </span>
                      </div>

                      <div className="neighbor-grid">
                        {result.neighbors.map((neighbor, index) => (
                          <div
                            className="neighbor-item"
                            key={`${neighbor.index}-${index}`}
                          >
                            <NeighborThumbnail pixels={neighbor.image} />
                            <strong>Digit {neighbor.label}</strong>
                            <small>
                              {neighbor.cosine_distance != null
                                ? `cos = ${neighbor.cosine_distance.toFixed(3)}`
                                : `d = ${Math.sqrt(neighbor.distance).toFixed(1)}`}
                            </small>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="result-empty">
                    <div className="result-empty-icon">
                      <Fingerprint size={24} aria-hidden="true" />
                    </div>
                    <strong>No prediction yet</strong>
                    <span>
                      Draw a digit on the canvas and click Predict Digit to
                      inspect the classification and nearest MNIST neighbors.
                    </span>
                  </div>
                )}
              </div>
            )}
          </aside>
        </div>
      )}

      {/* Mobile Google Lens Bottom Controls */}
      <div className="lens-bottom-controls">
        {(message || cameraError) && (
          <div className="lens-toast" role="status">
            {cameraError || message}
          </div>
        )}

        <div className="lens-shutter-row">
          {activeMode === "camera" ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="sr-only"
                onChange={handleImageUpload}
              />
              <button
                type="button"
                className="lens-circle-secondary"
                onClick={() => fileInputRef.current?.click()}
                aria-label="Upload photo from gallery"
              >
                {capturedImage ? (
                  <img src={capturedImage} alt="Captured thumbnail" />
                ) : (
                  <ImageIcon size={20} aria-hidden="true" />
                )}
              </button>
            </>
          ) : (
            <button
              type="button"
              className="lens-circle-secondary"
              onClick={() => {
                if (result || expressionResult) {
                  setMobileSheet("result");
                } else {
                  handleClear();
                }
              }}
              disabled={!hasDrawing && !result && !expressionResult}
              aria-label={
                result || expressionResult
                  ? "View latest result"
                  : "Clear canvas"
              }
            >
              {result ? (
                <span className="lens-mini-digit">{result.digit}</span>
              ) : expressionResult ? (
                <span className="lens-mini-digit">=</span>
              ) : (
                <Eraser size={19} aria-hidden="true" />
              )}
            </button>
          )}

          <button
            type="button"
            className="lens-shutter-btn"
            onClick={handleMobileShutter}
            disabled={predicting}
            aria-label={
              activeMode === "camera"
                ? "Capture and recognize digit"
                : taskMode === "expression"
                ? "Evaluate expression"
                : "Recognize digit"
            }
          >
            {predicting ? (
              <span className="lens-shutter-spinner" aria-hidden="true" />
            ) : (
              <Search size={24} strokeWidth={2.2} aria-hidden="true" />
            )}
          </button>

          <div className="lens-shutter-spacer" aria-hidden="true" />
        </div>

        <nav className="lens-mode-dock" aria-label="Recognition modes">
          <button
            type="button"
            className={`lens-dock-item ${
              activeMode === "sketch" && taskMode === "single" ? "active" : ""
            }`}
            onClick={() => switchToSketch("single")}
          >
            <Search size={18} aria-hidden="true" />
            <span>Digit</span>
          </button>

          <button
            type="button"
            className={`lens-dock-item ${
              activeMode === "camera" ? "active" : ""
            }`}
            onClick={() => startCamera()}
          >
            <Camera size={18} aria-hidden="true" />
            <span>Camera</span>
          </button>

          <button
            type="button"
            className={`lens-dock-item ${
              activeMode === "sketch" && taskMode === "expression"
                ? "active"
                : ""
            }`}
            onClick={() => switchToSketch("expression")}
          >
            <Calculator size={18} aria-hidden="true" />
            <span>Solve</span>
          </button>

          <button
            type="button"
            className={`lens-dock-item ${
              mobileSheet === "history" ? "active" : ""
            }`}
            onClick={() => setMobileSheet("history")}
          >
            <History size={18} aria-hidden="true" />
            <span>Recent</span>
          </button>
        </nav>
      </div>

      {/* Mobile Google Lens Bottom Sheet */}
      {mobileSheet && (
        <div
          className="lens-sheet-backdrop"
          onClick={() => setMobileSheet(null)}
        >
          <section
            className={`lens-sheet ${sheetDragging ? "is-dragging" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-label="Recognition details"
            style={{
              transform: `translateY(${sheetDragY}px)`,
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <div
              className="lens-sheet-drag-zone"
              onPointerDown={handleSheetDragStart}
              onPointerMove={handleSheetDragMove}
              onPointerUp={handleSheetDragEnd}
              onPointerCancel={handleSheetDragEnd}
            >
              <div className="lens-sheet-handle" aria-hidden="true" />

              <div className="lens-sheet-header">
                <h3>
                  {mobileSheet === "result"
                    ? taskMode === "expression"
                      ? "Expression Result"
                      : "Recognition Result"
                    : mobileSheet === "history"
                    ? "Recent Predictions"
                    : "How Digit Lens Works"}
                </h3>

                <button
                  type="button"
                  className="lens-sheet-close"
                  onClick={() => setMobileSheet(null)}
                  aria-label="Close panel"
                >
                  <X size={20} aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="lens-sheet-body">
              {mobileSheet === "result" && (
                <>
                  {taskMode === "expression" && expressionResult ? (
                    <div className="lens-expression-summary">
                      <div className="lens-expression-card">
                        <span>Recognized equation</span>
                        <strong>{expressionResult.expression}</strong>
                        <div className="lens-expression-answer">
                          <small>Result</small>
                          <b>{expressionResult.answer}</b>
                        </div>
                      </div>

                      {expressionResult.annotatedImage && (
                        <div className="annotated-preview-wrap">
                          <img
                            src={expressionResult.annotatedImage}
                            alt="Detected equation symbols"
                            className="annotated-preview-img"
                          />
                        </div>
                      )}
                    </div>
                  ) : result ? (
                    <div className="lens-result-summary">
                      <div className="lens-result-hero">
                        <div className="lens-result-digit">
                          <span>
                            {result.count > 1 ? "Digits" : "Predicted digit"}
                          </span>
                          <strong>{result.digit}</strong>
                        </div>

                        {result.annotatedImage ? (
                          <div className="lens-result-preview">
                            <span>Detections</span>
                            <img
                              src={result.annotatedImage}
                              alt="Detected digits"
                              className="annotated-preview-img"
                            />
                          </div>
                        ) : (
                          processedPixels && (
                            <div className="lens-result-preview">
                              <span>28 × 28 input</span>
                              <ProcessedImagePreview pixels={processedPixels} />
                            </div>
                          )
                        )}
                      </div>

                      {sortedVotes.length > 0 && (
                        <div className="lens-votes-list">
                          {sortedVotes.map((vote) => (
                            <div className="vote-row" key={vote.digit}>
                              <span className="vote-digit">{vote.digit}</span>
                              <div className="vote-track">
                                <div
                                  className={`vote-fill ${
                                    vote.digit === result.digit ? "winner" : ""
                                  }`}
                                  style={{ width: `${vote.percentage}%` }}
                                />
                              </div>
                              <span className="vote-value">
                                {Math.round(vote.percentage)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {result.neighbors?.length > 0 && (
                        <div className="lens-neighbors-block">
                          <h4>Nearest MNIST matches</h4>
                          <div className="lens-neighbors-grid">
                            {result.neighbors.map((neighbor, index) => (
                              <div
                                className="lens-neighbor-card"
                                key={`${neighbor.index}-${index}`}
                              >
                                <NeighborThumbnail pixels={neighbor.image} />
                                <strong>{neighbor.label}</strong>
                                <span>
                                  {neighbor.cosine_distance != null
                                    ? `cos=${neighbor.cosine_distance.toFixed(3)}`
                                    : `d=${Math.sqrt(neighbor.distance).toFixed(1)}`}
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="lens-empty-copy">
                      No prediction available yet.
                    </p>
                  )}

                  <button
                    type="button"
                    className="lens-sheet-action"
                    onClick={() => {
                      if (activeMode === "camera") {
                        retakeCameraPhoto();
                      } else {
                        handleClear();
                      }
                    }}
                  >
                    {activeMode === "camera" ? "Scan Another" : "Draw Another"}
                  </button>
                </>
              )}

              {mobileSheet === "history" && (
                <div className="lens-history-list">
                  {historyItems.length === 0 ? (
                    <p className="lens-empty-copy">
                      No saved predictions yet. Scan or draw a digit to see it
                      here.
                    </p>
                  ) : (
                    <>
                      <div className="lens-history-actions">
                        <span>{historyItems.length} saved</span>
                        <button
                          type="button"
                          className="lens-clear-history"
                          onClick={handleClearHistory}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          Clear all
                        </button>
                      </div>

                      {historyItems.slice(0, 12).map((item) => (
                        <div key={item.id} className="lens-history-row">
                          <div className="lens-history-digit">{item.digit}</div>
                          <div className="lens-history-meta">
                            <strong>
                              {item.mode === "camera" ? "Camera" : "Sketch"}
                            </strong>
                            <span>{formatHistoryTime(item.createdAt)}</span>
                          </div>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}

              {mobileSheet === "info" && (
                <div className="lens-info-copy">
                  <p>
                    <strong>Digit:</strong> Draw a single number (0–9) inside
                    the frame and tap the search shutter to classify it using
                    5,000 MNIST examples.
                  </p>
                  <p>
                    <strong>Camera:</strong> Point at a handwritten digit or
                    choose an image from your gallery.
                  </p>
                  <p>
                    <strong>Solve:</strong> Write a digit, an operator (+ − × ÷),
                    and a second digit from left to right.
                  </p>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* Desktop Studio Disclaimer */}
      <div className="disclaimer recognition-disclaimer">
        <CheckCircle2 size={15} aria-hidden="true" />
        Predictions for Sketch and Camera capture are served by the Hugging Face
        KNN + SymPy API.
      </div>
    </div>
  );
}
