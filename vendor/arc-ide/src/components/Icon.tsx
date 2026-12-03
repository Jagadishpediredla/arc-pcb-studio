import React, { memo } from 'react';

/**
 * Optimized Icon Component - Memoized to prevent unnecessary re-renders
 * Reduces INP (Interaction to Next Paint) time by avoiding expensive icon re-renders
 */

interface IconProps {
    name: string;
    className?: string;
    size?: 'xs' | 'sm' | 'base' | 'lg' | 'xl' | '2xl';
}

const sizeMap = {
    'xs': '!text-xs',
    'sm': '!text-sm',
    'base': '!text-base',
    'lg': '!text-lg',
    'xl': '!text-xl',
    '2xl': '!text-2xl'
};

const IconComponent: React.FC<IconProps> = ({ name, className = '', size = 'base' }) => {
    const sizeClass = sizeMap[size];

    return (
        <span
            className={`material-symbols-outlined ${sizeClass} ${className}`}
            aria-hidden="true"
        >
            {name}
        </span>
    );
};

// Memoize to prevent re-renders when props haven't changed
export const Icon = memo(IconComponent, (prev, next) => {
    return prev.name === next.name &&
        prev.className === next.className &&
        prev.size === next.size;
});

// Preset icon components for common use cases (even faster)
export const MenuIcon = memo(() => <Icon name="menu" size="xl" />);
export const CloseIcon = memo(() => <Icon name="close" size="xl" />);
export const SearchIcon = memo(() => <Icon name="search" size="sm" />);
export const SettingsIcon = memo(() => <Icon name="settings" size="xl" />);
export const FolderIcon = memo(() => <Icon name="folder_open" size="xl" />);

