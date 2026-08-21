// frontend/src/components/LoadingSkeleton.jsx
//
// This file previously declared the component but never exported it, so
// it could not be imported anywhere.
const LoadingSkeleton = ({ rows = 1, className = '' }) => (
  <div className={`animate-pulse space-y-4 ${className}`} aria-busy="true" aria-live="polite">
    {Array.from({ length: rows }).map((_, index) => (
      <div key={index} className="space-y-4">
        <div className="h-4 bg-gray-200 rounded w-3/4"></div>
        <div className="h-32 bg-gray-200 rounded"></div>
      </div>
    ))}
  </div>
);

export default LoadingSkeleton;
