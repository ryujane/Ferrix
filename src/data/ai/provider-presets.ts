export const presets = {
  OpenAI: "https://api.openai.com/v1",
  Anthropic: "https://api.anthropic.com/v1",
  DeepSeek: "https://api.deepseek.com/v1",
  Gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  OpenRouter: "https://openrouter.ai/api/v1",
  siliconFlow: "https://api.siliconflow.cn/v1",
  bailian: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  ark: "https://ark.cn-beijing.volces.com/api/v3",
  zhipu: "https://open.bigmodel.cn/api/paas/v4",
  Moonshot: "https://api.moonshot.cn/v1",
  Ollama: "http://127.0.0.1:11434/v1",
  "LM Studio": "http://127.0.0.1:1234/v1",
  custom: "",
};
export type Preset = keyof typeof presets;
