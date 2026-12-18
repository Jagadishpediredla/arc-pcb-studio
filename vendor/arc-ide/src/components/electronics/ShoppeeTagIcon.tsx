import React from 'react';

interface ShoppeeTagIconProps {
  size?: number;
  className?: string;
}

export const ShoppeeTagIcon: React.FC<ShoppeeTagIconProps> = ({ size = 20, className = "" }) => {
  return (
    <img
      src="/shoppee_app_icon.png"
      alt="Shoppee Agent"
      width={size}
      height={size}
      className={`object-contain inline-block shrink-0 select-none ${className}`}
      loading="lazy"
    />
  );
};
