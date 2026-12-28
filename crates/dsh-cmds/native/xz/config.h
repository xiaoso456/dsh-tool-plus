/*
 * What the `configure` of xz would find out, for the six platforms this is
 * built for. The library is built apart from this, by the crate `liblzma-sys`.
 */
#define PACKAGE "xz"
#define PACKAGE_NAME "XZ Utils"
#define PACKAGE_BUGREPORT "xz@tukaani.org"
#define PACKAGE_URL "https://tukaani.org/xz/"
#define LOCALEDIR ""
#define ASSUME_RAM 128

#define HAVE_STDBOOL_H 1
#define HAVE_STDINT_H 1
#define HAVE_INTTYPES_H 1
#define HAVE_MBRTOWC 1

#define HAVE_ENCODERS 1
#define HAVE_DECODERS 1
#define HAVE_ENCODER_LZMA1 1
#define HAVE_ENCODER_LZMA2 1
#define HAVE_ENCODER_X86 1
#define HAVE_ENCODER_ARM 1
#define HAVE_ENCODER_ARMTHUMB 1
#define HAVE_ENCODER_ARM64 1
#define HAVE_ENCODER_POWERPC 1
#define HAVE_ENCODER_IA64 1
#define HAVE_ENCODER_SPARC 1
#define HAVE_ENCODER_RISCV 1
#define HAVE_ENCODER_DELTA 1
#define HAVE_DECODER_LZMA1 1
#define HAVE_DECODER_LZMA2 1
#define HAVE_DECODER_X86 1
#define HAVE_DECODER_ARM 1
#define HAVE_DECODER_ARMTHUMB 1
#define HAVE_DECODER_ARM64 1
#define HAVE_DECODER_POWERPC 1
#define HAVE_DECODER_IA64 1
#define HAVE_DECODER_SPARC 1
#define HAVE_DECODER_RISCV 1
#define HAVE_DECODER_DELTA 1
#define HAVE_LZIP_DECODER 1

#ifdef _WIN32
#	define MYTHREAD_VISTA 1
#	define HAVE__FUTIME 1
#else
#	define _GNU_SOURCE 1
#	define _DARWIN_C_SOURCE 1
#	define MYTHREAD_POSIX 1
#	define HAVE_CLOCK_GETTIME 1
#	define HAVE_CLOCK_MONOTONIC 1
#	define HAVE_FUTIMENS 1
#	define HAVE_WCWIDTH 1
#	define HAVE_VASPRINTF 1
#	ifdef __APPLE__
#		define HAVE_OPTRESET 1
#		define HAVE_STRUCT_STAT_ST_ATIMESPEC_TV_NSEC 1
#	else
#		define HAVE_POSIX_FADVISE 1
#		define HAVE_STRUCT_STAT_ST_ATIM_TV_NSEC 1
#	endif
#endif
