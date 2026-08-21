// frontend/src/pages/Login.jsx
import React, { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';
import { Loader2, Mail, Lock, Eye, EyeOff } from 'lucide-react';
import Img from '../assets/f14.png';

const loginSchema = z.object({
    username: z.string().min(3, 'Username must be at least 3 characters'),
    password: z.string().min(6, 'Password must be at least 6 characters'),
});

const Login = () => {
    const { login } = useAuth();
    const [isLoading, setIsLoading] = useState(false);
    const [showPassword, setShowPassword] = useState(false);

    const {
        register,
        handleSubmit,
        formState: { errors },
    } = useForm({
        resolver: zodResolver(loginSchema),
    });

    const onSubmit = async (data) => {


        setIsLoading(true);
        try {
            await login(data.username, data.password);

            toast.success('Signed in successfully!', {
                position: 'top-center',
                autoClose: 2000,
            });



        } catch (err) {
            const message =
                err.response?.data?.detail || 'Network connection issue. Please try again.';
                console.log(message);
                toast.error(message, { position: 'top-center', autoClose: 4000 });

        } finally {
            setIsLoading(false);
        }
    };

    return (
        <>
            {/* AuthProvider already renders a ToastContainer that wraps the
                whole app. A second one here meant every toast was rendered
                twice while the login screen was mounted. */}

            {/* ── Full-screen wrapper ── */}
            <div className="min-h-screen flex flex-col lg:flex-row">

                {/* ── Left Panel (form) ── */}
                <div className="flex-1 flex flex-col justify-center px-6 py-9 sm:px-10 sm:py-10 md:px-16 md:py-12 lg:px-10 lg:py-12 bg-white">
                    <div className="w-full max-w-sm mx-auto">

                        {/* Heading */}
                        <div className="mb-8">
                            <h1 className="text-4xl font-bold text-gray-700 mb-1 tracking-tight">
                                Welcome back
                            </h1>
                            <p className="text-gray-500 text-base sm:text-sm">
                                Enter your details below to sign in
                            </p>
                        </div>

                        {/* Form */}
                        <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">

                            {/* ── Username ── */}
                            <div>
                                <label className="block text-xs font-medium text-gray-700 tracking-widest uppercase mb-2.5">
                                    Username
                                </label>
                                <div className="relative">
                                    <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                                        <Mail size={18} className="text-gray-500" />
                                    </div>
                                    <input
                                        {...register('username')}
                                        type="text"
                                        placeholder="name-1234"
                                        className="block w-full pl-11 pr-4 py-3.5 sm:py-3 bg-gray-50 border border-gray-100 rounded text-base sm:text-sm text-gray-900 placeholder-gray-500 focus:outline-none focus:border-[#3a8eed] focus:ring-2 focus:ring-[#3a8eed]/10 transition-all"
                                    />
                                </div>
                                {errors.username && (
                                    <p className="text-red-500 text-xs mt-1.5">{errors.username.message}</p>
                                )}
                            </div>

                            {/* ── Password ── */}
                            <div>
                                <label className="block text-xs font-medium text-gray-600 tracking-widest uppercase mb-2.5">
                                    Password
                                </label>
                                <div className="relative">
                                    <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                                        <Lock size={18} className="text-gray-500" />
                                    </div>
                                    <input
                                        {...register('password')}
                                        type={showPassword ? 'text' : 'password'}
                                        placeholder="•••••••••••"
                                        className="block w-full pl-11 pr-11 py-3.5 sm:py-3 bg-gray-50 border border-gray-100 rounded text-base sm:text-sm text-gray-900 placeholder-gray-500 focus:outline-none focus:border-[#3a8eed] focus:ring-2 focus:ring-[#3a8eed]/10 transition-all"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowPassword((prev) => !prev)}
                                        className="absolute inset-y-0 right-0 pr-4 flex items-center text-gray-400 hover:text-gray-600 transition-colors"
                                    >
                                        {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                                    </button>
                                </div>
                                {errors.password && (
                                    <p className="text-red-500 text-xs mt-1.5">{errors.password.message}</p>
                                )}
                            </div>

                            {/* ── Sign In Button ── */}
                            <button
                                type="submit"
                                disabled={isLoading}
                                className="w-full flex justify-center items-center py-3.5 sm:py-3 px-4 rounded text-base sm:text-sm font-semibold text-white bg-[#3a8eed] hover:bg-[#2b7de0] active:scale-[0.99] transition-all duration-150 disabled:opacity-60 disabled:pointer-events-none shadow-md shadow-[#3a8eed]/20 cursor-pointer"
                            >
                                {isLoading ? (
                                    <>
                                        <Loader2 className="animate-spin mr-2" size={17} />
                                        Signing in...
                                    </>
                                ) : (
                                    'Sign in'
                                )}
                            </button>

                        </form>
                    </div>
                </div>

                {/* ── Right Panel (image) — desktop only ── */}
                <div
                    className="hidden lg:flex flex-1 items-center justify-center relative overflow-hidden"
                    style={{ background: '#dce9f7' }}
                >
                    {/* Large white organic blob — top left */}
                    <div
                        className="absolute"
                        style={{
                            top: '-10%',
                            left: '-15%',
                            width: '80%',
                            height: '80%',
                            background: 'rgba(255,255,255,0.75)',
                            borderRadius: '0% 60% 60% 0% / 0% 50% 50% 0%',
                            transform: 'rotate(-10deg)',
                        }}
                    />

                    {/* Soft circle — bottom right */}
                    <div
                        className="absolute"
                        style={{
                            bottom: '-8%',
                            right: '-10%',
                            width: '25%',
                            height: '25%',
                            background: 'rgba(255,255,255,0.25)',
                            borderRadius: '50%',
                        }}
                    />

                    {/* Illustration */}
                    <div className="relative z-10 w-full max-w-[800px] px-4 flex items-center justify-center">
                        <img
                            src={Img}
                            alt="Login illustration"
                            className="w-full h-auto object-contain"
                        />
                    </div>
                </div>

            </div>
        </>
    );
};

export default Login;