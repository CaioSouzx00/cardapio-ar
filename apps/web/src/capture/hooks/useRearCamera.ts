import React from "react";
import {
  cameraErrorMessage,
  mapCameraError,
  requestRearCameraStream,
  stopMediaStream,
} from "../services/camera-utils";

export function useRearCamera() {
  const [cameraError, setCameraError] = React.useState("");
  const [cameraReady, setCameraReady] = React.useState(false);
  const [interrupted, setInterrupted] = React.useState(false);
  const [streamResolution, setStreamResolution] = React.useState<{
    width: number;
    height: number;
  } | null>(null);
  const [viewportOrientation, setViewportOrientation] = React.useState<"portrait" | "landscape">(
    typeof window !== "undefined" && window.innerWidth > window.innerHeight
      ? "landscape"
      : "portrait",
  );

  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);

  const syncResolutionFromVideo = React.useCallback((track?: MediaStreamTrack) => {
    const video = videoRef.current;
    const settings = track?.getSettings();
    const width = video?.videoWidth || settings?.width || 0;
    const height = video?.videoHeight || settings?.height || 0;
    if (width && height) setStreamResolution({ width, height });
  }, []);

  const stopCamera = React.useCallback(() => {
    stopMediaStream(streamRef.current);
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setCameraReady(false);
    setStreamResolution(null);
  }, []);

  const startCamera = React.useCallback(async () => {
    stopCamera();
    setCameraError("");
    setInterrupted(false);
    try {
      const stream = await requestRearCameraStream();
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          setCameraReady(false);
          setInterrupted(true);
        };
      }
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      syncResolutionFromVideo(track);
      setCameraReady(true);
    } catch (error) {
      setCameraError(cameraErrorMessage(mapCameraError(error)));
      setCameraReady(false);
    }
  }, [stopCamera, syncResolutionFromVideo]);

  React.useEffect(() => {
    void startCamera();
    return () => stopCamera();
  }, [startCamera, stopCamera]);

  React.useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        stopCamera();
        setInterrupted(true);
      }
    };
    const handleOrientation = () => {
      setViewportOrientation(window.innerWidth > window.innerHeight ? "landscape" : "portrait");
      syncResolutionFromVideo();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("orientationchange", handleOrientation);
    window.addEventListener("resize", handleOrientation);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("orientationchange", handleOrientation);
      window.removeEventListener("resize", handleOrientation);
    };
  }, [stopCamera, syncResolutionFromVideo]);

  return {
    videoRef,
    streamRef,
    cameraError,
    cameraReady,
    interrupted,
    streamResolution,
    viewportOrientation,
    startCamera,
    syncResolutionFromVideo,
  };
}
