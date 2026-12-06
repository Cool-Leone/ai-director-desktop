import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EditClipWaveform } from "../src/EditClipWaveform";
import { releaseEditAudioGain, setEditAudioGain } from "../src/editAudioPlayback";

function Fixture() {
  const [options, setOptions] = useState<any>({});
  (window as any).setWaveformOptions = setOptions;
  (window as any).setEditAudioGain = setEditAudioGain;
  (window as any).releaseEditAudioGain = releaseEditAudioGain;
  return <div>{["quiet", "loud"].map(id => <section key={id} id={id}><p>{id}</p><div style={{ width: 200, height: 12, position: "relative" }}><EditClipWaveform source={(window as any).sources[id]} width={200} start={0} scrollLeft={0} viewportWidth={200} duration={1} {...options} /></div></section>)}</div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
