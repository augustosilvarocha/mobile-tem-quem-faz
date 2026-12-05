import { resolveApiUrl } from "../config/api-url";

export const BASE_URL = resolveApiUrl(process.env.EXPO_PUBLIC_API_URL, __DEV__);
