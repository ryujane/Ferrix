import { Image, token } from "nsh";
import openai from "../assets/providers/openai.svg";
import anthropic from "../assets/providers/anthropic.svg";
import deepseek from "../assets/providers/deepseek.svg";
import gemini from "../assets/providers/gemini.svg";
import openrouter from "../assets/providers/openrouter.svg";
import siliconcloud from "../assets/providers/siliconcloud.svg";
import bailian from "../assets/providers/bailian.svg";
import volcengine from "../assets/providers/volcengine.svg";
import zhipu from "../assets/providers/zhipu.svg";
import moonshot from "../assets/providers/moonshot.svg";
import ollama from "../assets/providers/ollama.svg";
import lmstudio from "../assets/providers/lmstudio.svg";
import { presets } from "../data/ai/provider-presets";
import { Icon } from "./icon";

const marks = new Map([
  [presets.OpenAI, openai],
  [presets.Anthropic, anthropic],
  [presets.DeepSeek, deepseek],
  [presets.Gemini, gemini],
  [presets.OpenRouter, openrouter],
  [presets.siliconFlow, siliconcloud],
  [presets.bailian, bailian],
  [presets.ark, volcengine],
  [presets.zhipu, zhipu],
  [presets.Moonshot, moonshot],
  [presets.Ollama, ollama],
  [presets["LM Studio"], lmstudio],
]);

export function ProviderMark(props: { url: string; size: number }) {
  const src = () => marks.get(props.url.replace(/\/+$/, ""));
  return (
    <If when={!!src()} else={<Icon name="server" size={props.size} />}>
      <Image
        src={src()!}
        style={{
          width: props.size,
          height: props.size,
          tintColor: token("muted-foreground"),
        }}
      />
    </If>
  );
}
