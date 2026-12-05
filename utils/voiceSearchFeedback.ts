import { Alert } from "react-native";

export function showVoiceSearchError(message: string, retry?: () => void, recordAgain?: () => void) {
  Alert.alert("Busca por voz", message, [
    { text: "Fechar", style: "cancel" },
    ...(recordAgain ? [{ text: "Gravar novamente", onPress: recordAgain }] : []),
    ...(retry ? [{ text: "Tentar novamente", onPress: retry }] : []),
  ]);
}
