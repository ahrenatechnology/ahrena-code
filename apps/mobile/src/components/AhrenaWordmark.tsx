import type { ColorValue } from "react-native";
import Svg, { G, Path, Rect } from "react-native-svg";

export function AhrenaWordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 94.3941 / 56.96;
  return (
    <Svg
      accessibilityLabel="Ahrena"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 0 53.03 32"
    >
      <G transform="translate(10.515 0)">
        <Rect width="32" height="32" rx="8" fill="#f47720" />
        <Path
          d="M9 23 L16 8 L23 23"
          stroke="#17171b"
          strokeWidth="3"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Path
          d="M13 16.5 L19 16.5 L16 21.5 Z"
          fill="#df285d"
          stroke="#df285d"
          strokeWidth="1"
          strokeLinejoin="round"
        />
      </G>
    </Svg>
  );
}
