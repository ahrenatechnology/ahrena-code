// The production icon, as GitHub shows the Ahrena Code app, whatever this build's channel.
import appIconUrl from "../../../../ahrena/brand/generated/icon-180.png";

export function AhrenaAppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
