// Engraved contour lines are generated locally and scale with the empty state.
export function Landscape() {
  return (
    <svg className="landscape" viewBox="0 0 400 175" aria-hidden="true">
      <defs>
        <clipPath id="oval">
          <ellipse cx="200" cy="91" rx="190" ry="81" />
        </clipPath>
      </defs>
      <g clipPath="url(#oval)">
        <circle cx="239" cy="62" r="41" fill="var(--sun)" />
        {[0, 1, 2].map((k) => (
          <g
            key={k}
            fill="none"
            stroke={['var(--faint)', 'var(--sage)', 'var(--ink)'][k]}
            strokeWidth=".85"
          >
            {Array.from({ length: 35 }, (_, j) => {
              const y = k * 28 + 52 + j * 3;
              const path =
                k === 1
                  ? 'M0 ' +
                    y +
                    ' Q58 ' +
                    (y + 38) +
                    ' 146 ' +
                    (y + 10) +
                    ' T280 ' +
                    y +
                    ' T425 ' +
                    (y - 5)
                  : 'M0 ' +
                    y +
                    ' C95 ' +
                    (y - 48 + j) +
                    ' 120 ' +
                    (y - 21) +
                    ' 215 ' +
                    (y + 8) +
                    ' S330 ' +
                    (y - 57 + j) +
                    ' 415 ' +
                    (y - 13);
              return (
                <path
                  key={j}
                  d={path + (j === 0 ? 'V220H0Z' : '')}
                  fill={j === 0 ? 'var(--page)' : 'none'}
                />
              );
            })}
          </g>
        ))}
      </g>
      <path
        stroke="var(--rust)"
        strokeDasharray="3 4"
        fill="none"
        d="M54 96Q95 26 151 64T297 84T362 53"
      />
      {[
        [54, 96],
        [151, 64],
        [297, 84],
        [362, 53],
      ].map(([x, y]) => (
        <circle
          key={x}
          cx={x}
          cy={y}
          r="5"
          fill="var(--rust)"
          stroke="var(--page)"
          strokeWidth="2"
        />
      ))}
    </svg>
  );
}
