import React from 'react';
import { HeroUIProvider } from '@heroui/react';
import { MotionConfig } from 'framer-motion';

export const HeroUIWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return (
    <MotionConfig reducedMotion="user">
      <HeroUIProvider reducedMotion="user">{children}</HeroUIProvider>
    </MotionConfig>
  );
};
export default HeroUIWrapper;
