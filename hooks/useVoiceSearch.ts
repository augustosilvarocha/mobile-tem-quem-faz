import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import {
  RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder, useAudioRecorderState,
} from "expo-audio";
import { transcribeVoiceSearch } from "@/services/voice-search.service";
import { VoiceSearchSession } from "@/services/voiceSearchSession";
import { showVoiceSearchError } from "@/utils/voiceSearchFeedback";

type UseVoiceSearchOptions = {
  onError?: typeof showVoiceSearchError;
  onTranscript: (text: string, measurementId?: string) => void;
};

export function useVoiceSearch(options: UseVoiceSearchOptions) {
  const latest = useRef(options);
  latest.current = options;
  const sessionRef = useRef<VoiceSearchSession | null>(null);
  const recorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY, numberOfChannels: 1, sampleRate: 44100, bitRate: 128000,
  }, (status) => {
    if (status.isFinished || status.hasError) sessionRef.current?.recordingFinished(status.hasError);
  });
  const recorderState = useAudioRecorderState(recorder, 250);
  const [phase, setPhase] = useState<VoiceSearchSession["phase"]>("idle");
  const [processingSeconds, setProcessingSeconds] = useState(0);

  useEffect(() => {
    const session = new VoiceSearchSession({
      platform: Platform.OS,
      prepare: async () => {
        const permission = await requestRecordingPermissionsAsync();
        if (!permission.granted) throw new Error("Permita o acesso ao microfone para usar a busca por voz. Você também pode digitar o serviço.");
        await setAudioModeAsync({ allowsRecording: true, interruptionMode: "doNotMix", playsInSilentMode: true,
          shouldPlayInBackground: false, shouldRouteThroughEarpiece: false });
        await recorder.prepareToRecordAsync();
      },
      record: (seconds) => recorder.record({ forDuration: seconds }),
      stop: async () => {
        if (!recorder.getStatus().isRecording) return;
        try { await recorder.stop(); }
        catch (error) { if (recorder.getStatus().isRecording) throw error; }
      },
      uri: () => recorder.uri || recorder.getStatus().url,
      duration: () => recorder.getStatus().durationMillis,
      restore: () => setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }),
      transcribe: transcribeVoiceSearch,
      onState: setPhase,
      onTranscript: (text, id) => latest.current.onTranscript(text, id),
      onError: (message, retry, recordAgain) => (latest.current.onError || showVoiceSearchError)(message, retry, recordAgain),
    });
    sessionRef.current = session;
    return () => { session.dispose(); sessionRef.current = null; };
  }, [recorder]);

  useFocusEffect(useCallback(() => {
    sessionRef.current?.activate();
    setPhase("idle");
    return () => { sessionRef.current?.dispose(); };
  }, []));

  useEffect(() => {
    setProcessingSeconds(0);
    if (phase !== "processing") return;
    const started = Date.now();
    const timer = setInterval(() => setProcessingSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  const isTranscribing = phase === "processing";
  const isRecording = phase === "recording";
  const feedbackText = isTranscribing
    ? `${processingSeconds >= 10 ? "Ainda processando" : "Processando áudio"} · ${processingSeconds}s. Toque em cancelar para interromper.`
    : isRecording ? "Gravando. A gravação termina automaticamente em até 2 minutos."
    : phase === "preparing" ? "Preparando o microfone..." : "Áudio de até 2 minutos e 10 MiB. Você também pode digitar o serviço.";

  return {
    durationMillis: recorderState.durationMillis,
    handleVoiceSearch: () => sessionRef.current?.toggle(),
    isRecording, isTranscribing, isPreparing: phase === "preparing", feedbackText,
  };
}
