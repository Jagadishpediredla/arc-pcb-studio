import React from 'react';

interface AGUIMetricProps {
  label: string;
  value: string | number;
  color?: string;
}

export const AGUIMetric: React.FC<AGUIMetricProps> = ({ label, value, color = '#38bdf8' }) => {
  return (
    <div className="inline-flex flex-col items-center justify-center p-4 rounded-2xl bg-white/[0.03] border border-white/5 shadow-xl backdrop-blur-md min-w-[120px]">
      <div className="text-[10px] font-bold uppercase tracking-[0.2em] text-text-tertiary/60 mb-1">
        {label}
      </div>
      <div className="text-xl font-bold tracking-tight text-white tabular-nums" style={{ color }}>
        {value}
      </div>
    </div>
  );
};

export default AGUIMetric;
