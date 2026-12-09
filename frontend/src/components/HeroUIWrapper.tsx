import React from 'react';
import { HeroUIProvider } from '@heroui/react';
import { MotionConfig } from 'framer-motion';
import { useVisualViewport } from '../hooks/useVisualViewport';

export const HeroUIWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  useVisualViewport(true);

  return (
    <MotionConfig reducedMotion="user">
      <HeroUIProvider reducedMotion="user">{children}</HeroUIProvider>
    </MotionConfig>
  );
};
export default HeroUIWrapper;
